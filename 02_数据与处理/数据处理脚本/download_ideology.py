"""Resumable byte ranges for the published v2 archive. Validate ZIP CRCs."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import hashlib
import time
import zipfile
import requests

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "原始数据与档案"
URL = "https://data.mendeley.com/public-api/zip/2tdr9sjd83/download/2"
SIZE = 714151829
CHUNK = 16 * 1024 * 1024
DEST = RAW / "Reddit_Ideology_v2.zip"


def download_range(index):
    start = index * CHUNK
    end = min(SIZE, start + CHUNK) - 1
    path = RAW / "下载分片" / f"{index:03d}.part"
    if path.exists() and path.stat().st_size == end - start + 1:
        return path
    for attempt in range(8):
        try:
            with requests.get(URL, headers={"Range": f"bytes={start}-{end}"}, stream=True,
                              timeout=(15, 45)) as response:
                response.raise_for_status()
                if response.status_code != 206 or response.headers.get("Content-Range") != f"bytes {start}-{end}/{SIZE}":
                    raise ValueError("Unexpected Range response")
                with path.open("wb") as file:
                    for block in response.iter_content(1024 * 1024):
                        file.write(block)
            if path.stat().st_size != end - start + 1:
                raise ValueError("Incomplete byte range")
            print("range", index, "complete", flush=True)
            return path
        except (requests.RequestException, ValueError, OSError) as error:
            print("range", index, "retry", attempt, str(error)[:150], flush=True)
            time.sleep(min(15, 2 ** attempt))
    raise RuntimeError(f"Range {index} failed")


if __name__ == "__main__":
    RAW.mkdir(parents=True, exist_ok=True)
    (RAW / "下载分片").mkdir(exist_ok=True)
    if not DEST.exists() or DEST.stat().st_size != SIZE:
        with ThreadPoolExecutor(max_workers=6) as pool:
            paths = list(pool.map(download_range, range((SIZE + CHUNK - 1) // CHUNK)))
        temporary = DEST.with_suffix(".assembling")
        with temporary.open("wb") as file:
            for path in paths:
                with path.open("rb") as source:
                    while block := source.read(1024 * 1024):
                        file.write(block)
        with zipfile.ZipFile(temporary) as archive:
            if archive.testzip() is not None:
                raise ValueError("ZIP CRC validation failed")
        temporary.replace(DEST)
    with DEST.open("rb") as file:
        print("SHA256", hashlib.file_digest(file, "sha256").hexdigest(), flush=True)
