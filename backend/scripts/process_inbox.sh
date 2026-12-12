#!/bin/zsh
# Add every audio file in the inbox folder that has not been added yet (copy + YouTube metadata lookup).
#   scripts/process_inbox.sh ["/path/to/folder"]      prints "NEW n" and the per-song lines; nothing if no new file
cd "$(dirname "$0")/.." || exit 1
INBOX="${1:-$HOME/Music/Global Records MP3}"
SEEN=data/raw/inbox_seen.txt
touch "$SEEN"
new=()
for f in "$INBOX"/*.(mp3|m4a|wav|flac)(N); do
  case "$f" in *"(1)."*|*"(2)."*) continue;; esac      # browser duplicates
  grep -qxF "${f:t}" "$SEEN" || new+=("$f")
done
(( ${#new} )) || exit 0
echo "NEW ${#new}"
.venv/bin/python -u scripts/add_local_songs.py "${new[@]}" 2>&1 | grep --line-buffered -v -i -E "warn|deprecat"
[[ ${pipestatus[1]} -eq 0 ]] || { echo "FAILED: import did not finish, nothing marked as done"; exit 1; }
for f in "${new[@]}"; do echo "${f:t}" >> "$SEEN"; done
