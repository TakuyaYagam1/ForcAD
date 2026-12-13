"""Build independent Skills stacks from the same Compose file as the example."""

import copy
import ipaddress

import yaml


class ComposeLoader(yaml.SafeLoader):
    pass


def reset_value(loader, node):
    if isinstance(node, yaml.SequenceNode):
        return loader.construct_sequence(node)
    return loader.construct_mapping(node)


ComposeLoader.add_constructor("!reset", reset_value)
ComposeLoader.add_constructor("!override", reset_value)


def skills_stack(template, team, build):
    # Only nginx shares the routed namespace. Scope DNS aliases to each team.
    services = {}
    for role, definition in template["services"].items():
        service = copy.deepcopy(definition)
        if "build" in service:
            service["image"] = f"forcad-demo-skills-{role}:local"
            if build:
                context = service["build"]["context"].removeprefix("./")
                service["build"]["context"] = f"../../example_game_service/service/{context}"
            else:
                del service["build"]
        if "depends_on" in service:
            service["depends_on"] = {
                f"{team}-{name}": condition
                for name, condition in service["depends_on"].items()
            }
        if "volumes" in service:
            service["volumes"] = [f"{team}-{mount}" for mount in service["volumes"]]
        if role == "frontend":
            del service["ports"]
            del service["networks"]
            service["network_mode"] = f"service:{team}"
            service["depends_on"][team] = {"condition": "service_healthy"}
        elif "networks" in service:
            service["networks"] = {
                f"{team}-{name}": {"aliases": [role]} for name in service["networks"]
            }
        services[f"{team}-{role}"] = service
    return services


def compose_teams(root, inventory, capture_filter):
    source = yaml.load(
        (root / "deployment/docker/compose.demo.yml").read_text(), Loader=ComposeLoader
    )
    template = yaml.safe_load(
        (root / "example_game_service/service/docker-compose.yml").read_text()
    )
    services = {}
    networks = {}
    volumes = {}
    router_networks = {}
    # Two private bridges per team, up to 32 teams.
    private_subnets = ipaddress.ip_network("172.30.242.0/23").subnets(new_prefix=29)
    for index, team in enumerate(inventory):
        number = team["id"]
        network = f"demo-team{number}"
        private = f"{network}-skills"
        subnet = ipaddress.IPv4Network(team["network"])
        networks[network] = {
            "internal": True,
            "ipam": {
                "config": [
                    {"subnet": str(subnet), "gateway": str(subnet.broadcast_address - 1)}
                ]
            },
        }
        for name in template["networks"]:
            networks[f"{network}-{name}"] = {
                "internal": True,
                "ipam": {"config": [{"subnet": str(next(private_subnets))}]},
            }
        router_networks[network] = {
            "ipv4_address": team["gateway"],
            "interface_name": team["interface"],
        }
        services[network] = {
            **source["x-team"],
            "environment": {"DEMO_GATEWAY": team["gateway"]},
            "networks": {
                network: {"ipv4_address": team["vulnbox"], "interface_name": "eth0"},
                private: {"interface_name": "eth1"},
            },
        }
        volumes.update({f"{network}-{name}": {} for name in template["volumes"]})
        services.update(skills_stack(template, network, build=index == 0))
        services[f"demo-player{number}"] = {
            **source["x-player"],
            "networks": {
                "demo-wan": {
                    "ipv4_address": f"172.30.241.{10 + number}",
                    "interface_name": "eth0",
                }
            },
            "volumes": [
                f"../../.demo/network/players/team{number}.conf:/app/keys/wg0.conf:ro"
            ],
        }
    services["demo-router"] = {"networks": router_networks}
    command = list(source["services"]["demo-sensor"]["command"])
    command[command.index("-f") + 1] = capture_filter
    services["demo-sensor"] = {"command": command}
    return yaml.safe_dump(
        {"services": services, "networks": networks, "volumes": volumes},
        sort_keys=False,
    )
