"""自检中断时，末尾已经拍到的画面也要能看。"""
import json

import pytest

from testing.recording import native


def sample(folder, stamps=(15, 155, 250), reported=3, duration=.26, missed=0):
    note = {
        "duration": duration, "frames": reported, "missed": missed,
        "steps": [{"name": "等待确认", "phase": "start", "time": .02}],
    }
    path = folder / "chapters.json"
    path.write_text(json.dumps(note))
    for n in stamps:
        (folder / f"{n:012d}.jpg").write_bytes(str(n).encode())
    return note


def test_complete_capture_reaches_last_frame_without_changing_start_times(tmp_path):
    note = sample(tmp_path)
    film = native.sampling(tmp_path)
    assert film.chapters == note["steps"]
    assert film.trailing == 0 and len(film.frames) == 3
    assert [p.read_bytes() for p in film.playback()] == [b"15", b"15", b"155", b"250"]


def test_interrupted_recording_uses_frames_beyond_last_checkpoint_without_inventing_success(tmp_path):
    note = sample(tmp_path, reported=1, duration=.1)
    film = native.sampling(tmp_path)
    assert film.trailing == 2
    assert list(film.playback())[-1].read_bytes() == b"250"
    assert film.end > 300
    assert film.chapters == note["steps"]
    assert json.loads((tmp_path / "chapters.json").read_text()) == note


def test_recording_keeps_last_hold_and_avoids_a_duplicate_frame_at_exact_boundary(tmp_path):
    sample(tmp_path, stamps=(0, 100, 200), duration=.3)
    assert [f.stem.lstrip("0") for f in native.sampling(tmp_path).playback()] == ["", "100", "200"]
    sample(tmp_path, stamps=(0, 100, 200), duration=.56)
    assert [f.read_bytes() for f in native.sampling(tmp_path).playback()][2:] == [b"200"] * 4


@pytest.mark.parametrize("reported,missed", [(4, 0), (3, 1)])
def test_recording_never_conceals_missing_capture_files(tmp_path, reported, missed):
    sample(tmp_path, reported=reported, missed=missed)
    with pytest.raises(ValueError, match="缺帧"):
        native.sampling(tmp_path)


def test_capture_symlink_is_not_a_source(tmp_path):
    sample(tmp_path, stamps=(15, 155))
    foreign = tmp_path / "other.jpg"
    foreign.write_bytes(b"ignore")
    (tmp_path / "000000000250.jpg").symlink_to(foreign)
    with pytest.raises(ValueError, match="缺帧"):
        native.sampling(tmp_path)


@pytest.mark.parametrize("reported,duration", [(3, .26), (1, .1)])
def test_the_encoder_always_receives_the_final_jpeg(tmp_path, monkeypatch, reported, duration):
    from unittest.mock import MagicMock, call

    sample(tmp_path, reported=reported, duration=duration)
    encoder = MagicMock()
    encoder.wait.return_value = 0
    fake = MagicMock()
    fake.return_value.__enter__.return_value = encoder
    monkeypatch.setattr(native.subprocess, "Popen", fake)
    native.encode(tmp_path, tmp_path / "preview.mp4")
    assert encoder.stdin.write.call_args_list == [call(b"15"), call(b"15"), call(b"155"), call(b"250")]
