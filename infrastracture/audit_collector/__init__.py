"""Pure helpers for the optional ForcAD audit collector bundle.

The router renderer can use these helpers with its derived inventory. No private
keys or credentials are read or generated here.
"""

from .core import (
    InventoryIdentity,
    RetentionPolicy,
    collector_install_args,
    load_inventory,
    parse_gateways,
    render_collector_config,
    render_inputs,
    validate_inventory,
)

__all__ = [
    "InventoryIdentity",
    "RetentionPolicy",
    "collector_install_args",
    "load_inventory",
    "parse_gateways",
    "render_collector_config",
    "render_inputs",
    "validate_inventory",
]
