"""网页调试工具：在调试页面里填的密钥，不能留在项目文件夹里。"""

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def dev(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    spec = importlib.util.spec_from_file_location("dev", ROOT / "scripts" / "dev.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.DATA = tmp_path / "project" / "data" / "dev"
    module.DATA.mkdir(parents=True)
    return module


def test_settings_live_in_the_home_folder_next_to_the_real_ones(dev, tmp_path):
    place = dev.settings_file()
    assert place.is_relative_to(tmp_path / "home" / ".deepmind-query") and place.name != "model.json"  # 不能盖掉应用自己的
    assert not place.is_relative_to(ROOT)


def test_settings_left_in_the_project_by_older_versions_are_moved_once(dev):
    old = dev.DATA / "model.json"
    old.write_text("旧的设置")
    old.chmod(0o600)
    place = dev.settings_file()
    assert place.read_text() == "旧的设置" and not old.exists() and place.stat().st_mode & 0o077 == 0
    old.write_text("又冒出来一份")
    assert dev.settings_file().read_text() == "旧的设置"  # 已经有了就不覆盖
