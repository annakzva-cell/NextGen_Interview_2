"""Собирает инструкцию со ссылкой и QR-кодом.

Без ключа:  python make_instruction.py
С ключом:   python make_instruction.py <ACCESS_CODE>
Версия с ключом пишется в Инструкция_для_рассылки.html (файл в .gitignore).
"""
import pathlib
import re
import sys

import segno

BASE_URL = "https://195-133-77-55.sslip.io"
ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / "Инструкция_пользователя.html"
KEYED = ROOT / "Инструкция_для_рассылки.html"

HINT_PLAIN = ("Пароль куратор получает у Анны, сотрудник — в письме от куратора. "
              "Если сайт не открывается, отключи рабочий VPN.")
HINT_KEYED = ("Ссылка и QR-код сразу пускают на платформу, пароль вводить не нужно. "
              "Не пересылай их за пределы компании. Если сайт не открывается, отключи рабочий VPN.")


def build(text, url, hint):
    qr = segno.make(url, error="m")
    size = qr.symbol_size(scale=2, border=1)[0]
    svg = qr.svg_inline(scale=2, border=1, dark="#0f172a")
    svg = svg.replace(f'<svg width="{size}" height="{size}"',
                      f'<svg viewBox="0 0 {size} {size}" width="66" height="66"', 1)
    text = re.sub(r'<div class="qr">.*?</svg></div>', lambda _: f'<div class="qr">{svg}</div>',
                  text, count=1, flags=re.S)
    text = re.sub(r'<a class="url" href="[^"]*">', f'<a class="url" href="{url}">', text, count=1)
    return re.sub(r'(<div class="hint">)[^<]*(</div>)', lambda m: m.group(1) + hint + m.group(2),
                  text, count=1)


def main():
    text = SOURCE.read_text(encoding="utf-8")
    SOURCE.write_text(build(text, BASE_URL, HINT_PLAIN), encoding="utf-8")
    if len(sys.argv) > 1:
        key = sys.argv[1].strip()
        KEYED.write_text(build(text, f"{BASE_URL}/?key={key}", HINT_KEYED), encoding="utf-8")
        print(f"готово: {KEYED.name}")
    print(f"готово: {SOURCE.name}")


if __name__ == "__main__":
    main()
