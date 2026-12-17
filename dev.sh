#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="${PYTHON_BIN:-python3}"
VENV_DIR="${VENV_DIR:-.venv}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"

fail() {
  printf '\nОшибка: %s\n' "$1" >&2
  exit 1
}

command -v "$PYTHON_BIN" >/dev/null 2>&1 || fail "Не найден $PYTHON_BIN. Установи Python 3."
command -v rustc >/dev/null 2>&1 || fail "Не найден rustc. Для сборки игрового WASM нужен Rust."
command -v cargo >/dev/null 2>&1 || fail "Не найден cargo."
command -v wasm-pack >/dev/null 2>&1 || fail "Не найден wasm-pack. В Arch Linux: sudo pacman -S wasm-pack rust-wasm"

TARGET="wasm32-unknown-unknown"
TARGET_LIBDIR="$(rustc --print target-libdir --target "$TARGET" 2>/dev/null || true)"
[[ -n "$TARGET_LIBDIR" && -d "$TARGET_LIBDIR" ]] || fail "Rust target $TARGET не установлен. В Arch Linux установи его командой: sudo pacman -S rust-wasm"

if [[ ! -d "$VENV_DIR" ]]; then
  printf 'Создаю виртуальное окружение Python...\n'
  "$PYTHON_BIN" -m venv "$VENV_DIR"
fi

VENV_PYTHON="$ROOT_DIR/$VENV_DIR/bin/python"
[[ -x "$VENV_PYTHON" ]] || fail "Не найден Python внутри $VENV_DIR."

printf '\n[1/3] Проверяю Python-зависимости...\n'
"$VENV_PYTHON" -m pip install -r requirements.txt

printf '\n[2/3] Пересобираю Rust/WebAssembly renderer...\n'
(
  cd app/rust-renderer
  wasm-pack build --target web --release --out-dir ../static/rust-renderer/pkg
)

printf '\n[3/3] Запускаю Knowcraft...\n'
printf 'Адрес: http://%s:%s\n' "$HOST" "$PORT"
printf 'Игровая страница: http://%s:%s/game\n' "$HOST" "$PORT"
printf 'Rust preview: http://%s:%s/game?rust-preview=1\n\n' "$HOST" "$PORT"

exec "$VENV_PYTHON" -m uvicorn app.main:app --reload --host "$HOST" --port "$PORT"
