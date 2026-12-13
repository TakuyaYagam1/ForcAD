"""Check transport and HTTP separately inside the local network namespace."""

import argparse
import http.client
import json
import socket


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("http", "tcp"))
    parser.add_argument("host")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--path", default="/healthz")
    args = parser.parse_args()
    try:
        sock = socket.create_connection((args.host, args.port), timeout=2)
    except OSError:
        print(json.dumps({"connected": False}))
        raise SystemExit(1) from None
    result = {"connected": True}
    with sock:
        if args.kind == "http":
            conn = http.client.HTTPConnection(args.host, args.port, timeout=2)
            conn.sock = sock
            try:
                conn.request("GET", args.path)
                with conn.getresponse() as response:
                    result["status"] = response.status
                    if args.path == "/healthz" and json.loads(response.read(4096)) != {"status": "ok"}:
                        raise ValueError("unexpected Skills health response")
            except (OSError, ValueError, http.client.HTTPException) as exc:
                print(json.dumps({"connected": True, "error": type(exc).__name__}))
                raise SystemExit(2) from None
            finally:
                conn.close()
    print(json.dumps(result))


if __name__ == "__main__":
    main()
