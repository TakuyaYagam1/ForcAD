import unittest

from example_game_service.farm import accepted_count, parse_env, quote_sql_literal


class FarmHelpersTests(unittest.TestCase):
    def test_parse_env_ignores_comments_and_blank_lines(self):
        self.assertEqual(
            parse_env("# comment\nPOSTGRES_USER=forcad\n\nPOSTGRES_PASSWORD=secret\n"),
            {"POSTGRES_USER": "forcad", "POSTGRES_PASSWORD": "secret"},
        )

    def test_accepted_count_reads_receiver_messages(self):
        self.assertEqual(
            accepted_count([
                {"msg": "Flag accepted! Earned 12 flag points!"},
                {"msg": "Flag is invalid or too old."},
                {"msg": "Flag accepted! Earned 4 flag points!"},
            ]),
            2,
        )

    def test_quote_sql_literal_escapes_team_names(self):
        self.assertEqual(quote_sql_literal("danosito's ai farm"), "'danosito''s ai farm'")


if __name__ == "__main__":
    unittest.main()
