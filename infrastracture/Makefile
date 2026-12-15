PYTHON ?= $(or $(wildcard $(abspath ../api/.venv/bin/python)),python3)
.DEFAULT_GOAL := render

.PHONY: render test test-network test-game test-dashboards test-dependencies
.PHONY: provision-plan template provision provision-status provision-destroy
.PHONY: deploy-router deploy-vpn deploy-forcad deploy-vulnboxes

PROVISION = $(PYTHON) -B -m provisioning

provision-plan:
	$(PROVISION) plan

template:
	$(PROVISION) template

provision:
	$(PROVISION) apply

deploy-router deploy-vpn deploy-forcad:
	$(PROVISION) apply --role $(patsubst deploy-%,%,$@)

deploy-vulnboxes:
	$(PROVISION) apply --role vulnbox

provision-status:
	$(PROVISION) status

provision-destroy:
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
