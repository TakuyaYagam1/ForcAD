import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import patch

from example_game_service.checker.client import Client
from example_game_service.checker.protocol import Failure, Status


class UserAgentTests(unittest.TestCase):
    def test_requests_send_one_nonempty_user_agent_each(self):
        received = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                received.append(self.headers.get_all("User-Agent"))
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *_args):
                pass

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            client = Client(f"127.0.0.1:{server.server_port}")
            thread = threading.Thread(target=server.serve_forever, args=(0.01,))
            thread.start()
            try:
                with patch("checklib.rnd_useragent", side_effect=["", "One/1", "One/1", "Two/2"]):
                    for _ in range(2):
                        client.request_json("GET", "/healthz", 200)
            finally:
                server.shutdown()
                thread.join()
        self.assertEqual(received, [["One/1"], ["Two/2"]])

    def test_unusable_list_reports_checker_error_instead_of_service_failure(self):
        client = Client("127.0.0.1")
        with patch("checklib.rnd_useragent", return_value="bad\r\nX-Other: value"):
            with self.assertRaises(Failure) as raised:
                client.request_json("GET", "/healthz", 200)
        self.assertEqual(raised.exception.status, Status.CHECK_FAILED)

    def test_header_override_is_rejected_before_connecting(self):
        client = Client("127.0.0.1")
        with self.assertRaises(Failure) as raised:
            client.request_json("GET", "/healthz", 200, headers={"user-AGENT": "Other/1"})
        self.assertEqual(raised.exception.status, Status.CHECK_FAILED)
