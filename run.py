"""Run the local-only Zenom application."""

from __future__ import annotations

import argparse
import logging

from zenom.api import create_server


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the local Zenom foundation")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: localhost)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    server = create_server(args.host, args.port)
    print(f"Zenom local UI: http://{args.host}:{args.port}/")
    print("Press Ctrl+C to stop. No outbound provider calls are configured.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Zenom.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
