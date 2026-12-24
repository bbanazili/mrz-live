"""mrz-live [photo ...]: without photos it opens the live camera page."""
import argparse
import json
import sys
import webbrowser

from .fields import MrzError
from .reader import read
from .server import make_server


def main(argv=None):
    p = argparse.ArgumentParser(prog="mrz-live", description="Live camera MRZ scanner for ID cards and passports.")
    p.add_argument("photo", nargs="*", help="read these JPEG/PNG files and print JSON instead of opening the camera page")
    p.add_argument("--port", type=int, default=8765, help="default 8765; 0 picks a free one")
    p.add_argument("--no-browser", action="store_true", help="do not open the page automatically")
    args = p.parse_args(argv)
    if args.photo:
        failed = False
        for path in args.photo:
            try:
                result = read(path)
            except (MrzError, OSError) as e:
                result, failed = {"error": getattr(e, "code", "bad_image"), "message": str(e)}, True
            print(json.dumps(result, ensure_ascii=False))
        return int(failed)
    try:
        server = make_server(args.port)
    except (OSError, OverflowError):
        p.error(f"port {args.port} is not available, choose another one with --port")
    url = f"http://localhost:{server.server_port}/"
    print(f"{url}  (Ctrl+C to stop)", flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
