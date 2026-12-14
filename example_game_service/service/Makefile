COMPOSE ?= docker compose

COMPONENTS := backend frontend preview
SELECTED := $(filter $(COMPONENTS),$(MAKECMDGOALS))
SERVICES := $(if $(SELECTED),$(SELECTED),$(COMPONENTS))

.PHONY: generate generate-check up rebuild restart down status logs $(COMPONENTS)

generate generate-check:
	$(MAKE) -C backend $@

up:
	$(COMPOSE) up -d --build --wait $(SELECTED)

rebuild:
	$(COMPOSE) build $(SERVICES)
	$(COMPOSE) up -d --no-deps --no-build --pull never --force-recreate --wait $(SERVICES)

restart:
	$(COMPOSE) restart $(SERVICES)
	$(COMPOSE) up -d --no-build --pull never --wait $(SERVICES)

down:
	$(COMPOSE) down

status:
	$(COMPOSE) ps $(SELECTED)

logs:
	$(COMPOSE) logs --tail=100 $(SELECTED)

$(COMPONENTS):
	@:
