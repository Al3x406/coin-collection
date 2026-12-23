"""Collection-wide metrics, independent of catalogue filtering and pagination."""
from math import fsum


def currency_issuers(coins, notes):
    return sorted({
        item.country.strip()
        for group in (coins, notes)
        for item in group
        if item.country and item.country.strip()
    })


def coin_stats(all_coins):
    total_coins = sum(coin.quantity or 1 for coin in all_coins)

    unique_type_keys = set()
    for coin in all_coins:
        if coin.numista_type_id:
            unique_type_keys.add(("numista", coin.numista_type_id))
        else:
            unique_type_keys.add((
                "local",
                (coin.name or "").strip().lower(),
                (coin.country or "").strip().lower(),
                (coin.denomination or "").strip().lower()
            ))
    unique_types = len(unique_type_keys)
    return total_coins, unique_types


def collection_values(coins, notes, artifacts, field="estimated_value"):
    def currency_total(items):
        return fsum((getattr(item, field) or 0) * (item.quantity or 1) for item in items)

    values = {
        "Coins": currency_total(coins),
        "Banknotes": currency_total(notes),
        "Cabinet": fsum(getattr(item, field) or 0 for item in artifacts),
    }
    return values, fsum(values.values())
