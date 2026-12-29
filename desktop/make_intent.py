"""构建固定版本的 llama.cpp。无服务、命令行工具或模型权重进入应用。"""
import hashlib
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

COMMIT = "7b923e60af99239b876f33c192b736623ab573cf"
SHA256 = "f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0"
URL = f"https://codeload.github.com/ggml-org/llama.cpp/tar.gz/{COMMIT}"


def _invoke(*args):
    run = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if run.returncode:
        raise SystemExit("构建本机意图推理组件失败\n" + run.stdout[-3000:])


def _unpack(work: Path) -> Path:
    archive = os.environ.get("MINDNOVA_LLAMA_ARCHIVE")
    if not archive:
        archive = work / "llama.tar.gz"
        _invoke("/usr/bin/curl", "--fail", "--silent", "--show-error", "--proto", "=https", "--retry", "2",
                "--max-time", "300", "--max-filesize", "64000000", "--output", archive, URL)
    with open(archive, "rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != SHA256:
            raise SystemExit("llama.cpp 源码校验不通过，已停止构建。")
        file.seek(0)
        with tarfile.open(fileobj=file, mode="r:gz") as bundle:
            bundle.extractall(work, filter="data")
    return work / f"llama.cpp-{COMMIT}"


def build_intent(contents: Path):
    if not shutil.which("cmake"):
        raise SystemExit("构建 Apple Silicon 本机推理组件需要 CMake 3.22 或更高版本。")
    project = Path(__file__).parent / "local_intent"
    with tempfile.TemporaryDirectory(prefix="mn-llama-") as tmp:
        work = Path(tmp)
        source = _unpack(work)
        target = work / "build"
        _invoke("cmake", "-S", project, "-B", target, f"-DLLAMA_SOURCE={source}", "-DCMAKE_BUILD_TYPE=Release",
                "-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0", "-DCMAKE_OSX_ARCHITECTURES=arm64")
        _invoke("cmake", "--build", target, "--target", "mindnova-intent", "-j", str(min(6, os.cpu_count() or 2)))
        binary = contents / "Helpers" / "mindnova-intent"
        shutil.copyfile(target / binary.name, binary)
        binary.chmod(0o755)
        _invoke("/usr/bin/strip", "-x", binary)
        notices = contents / "Resources" / "licenses" / "llama.cpp"
        notices.mkdir(parents=True)
        for license in [source / "LICENSE", *sorted((source / "licenses").glob("LICENSE*"))]:
            shutil.copyfile(license, notices / license.name)
        (notices / "source.txt").write_text(f"https://github.com/ggml-org/llama.cpp/commit/{COMMIT}\n")
