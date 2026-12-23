import unittest
from types import SimpleNamespace as Item

from collection_stats import coin_stats, collection_values, currency_issuers


class CollectionStatsTests(unittest.TestCase):
    def test_mixed_collection(self):
        coins = [Item(quantity=2, country=" Canada ", numista_type_id=42,
                      estimated_value=4, purchase_price=1)]
        notes = [Item(quantity=3, country="Canada", estimated_value=5, purchase_price=2),
                 Item(quantity=None, country="Japan", estimated_value=1, purchase_price=None),
                 Item(quantity=1, country=" ", estimated_value=None, purchase_price=None)]
        cabinet = [Item(estimated_value=10, purchase_price=5)]
        self.assertEqual(coin_stats(coins), (2, 1))
        self.assertEqual(currency_issuers(coins, notes), ["Canada", "Japan"])
        self.assertEqual(collection_values(coins, notes, cabinet),
                         ({"Coins": 8, "Banknotes": 16, "Cabinet": 10}, 34))
        self.assertEqual(collection_values(coins, notes, cabinet, "purchase_price")[1], 13)

    def test_empty(self):
        self.assertEqual(coin_stats([]), (0, 0))
        self.assertEqual(currency_issuers([], []), [])
        self.assertEqual(collection_values([], [], [])[1], 0)
