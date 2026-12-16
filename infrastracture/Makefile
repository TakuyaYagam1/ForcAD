PYTHON ?= $(or $(wildcard $(abspath ../api/.venv/bin/python)),python3)
.DEFAULT_GOAL := render

.PHONY: render test test-network test-game test-dashboards test-dependencies
.PHONY: provision-plan template provision provision-status provision-destroy
.PHONY: deploy-router deploy-vpn deploy-forcad deploy-vulnboxes

PROVISION = $(PYTHON) -B -m provisioning
# Only a command-line assignment selects a guest. An inherited VMID still
# blocks operations that would otherwise ignore it and affect the whole batch.
ifeq ($(origin VMID),command line)
GUEST_FILTER = $(if $(strip $(value VMID)),--vmid "$$VMID",$(error VMID must not be empty))
VMID_SET := yes
else
GUEST_FILTER :=
VMID_SET := $(value VMID)
endif

provision-plan:
	$(PROVISION) plan $(GUEST_FILTER)

template:
	$(if $(VMID_SET),$(error template does not support VMID; set proxmox.template_id instead))
	$(PROVISION) template

provision:
	$(PROVISION) apply $(GUEST_FILTER)

deploy-router deploy-vpn deploy-forcad:
	$(PROVISION) apply --role $(patsubst deploy-%,%,$@) $(GUEST_FILTER)

deploy-vulnboxes:
	$(PROVISION) apply --role vulnbox $(GUEST_FILTER)

provision-status:
	$(PROVISION) status $(GUEST_FILTER)

provision-destroy:
	$(if $(VMID_SET),$(error provision-destroy does not support VMID; refusing batch removal))
	$(PROVISION) destroy --confirm "$$CONFIRM"

render:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) render.py

test:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s tests -p 'test_*.py' -v

test-network:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_network.py

test-game:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_game.py

test-dashboards:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_dashboards.py

test-dependencies:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_dependencies.py --debian 12
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_dependencies.py --debian 13
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_dependencies.py --debian 13 --role vpn
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) tests/run_dependencies.py --debian 13 --bootstrap
