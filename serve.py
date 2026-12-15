"""Serve o painel web em http://localhost:8791 para testar neste computador.

Só para desenvolvimento: no celular a página precisa vir de um endereço https.
"""
from __future__ import annotations

import argparse
import logging
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "127.0.0.1"
DEFAULT_PORT = 8791
ROOT = Path(__file__).resolve().parent
log = logging.getLogger("painel-sl90-web")


class PanelHandler(SimpleHTTPRequestHandler):
    # O registro do Windows às vezes diz que .js é texto puro, e aí o navegador recusa o módulo.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
        ".webmanifest": "application/manifest+json",
    }

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    def log_message(self, format: str, *args: object) -> None:
        log.info("%s %s", self.address_string(), format % args)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    port = parser.parse_args().port
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    handler = partial(PanelHandler, directory=str(ROOT))
    with ThreadingHTTPServer((HOST, port), handler) as server:
        log.info("painel web em http://localhost:%d (Ctrl+C para sair)", port)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            log.info("encerrado")


if __name__ == "__main__":
    main()
