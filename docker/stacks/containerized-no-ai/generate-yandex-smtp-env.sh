#!/usr/bin/env bash
set -euo pipefail

ACCOUNT="${YANDEX_SMTP_ACCOUNT:-roman@kovenya.ru}"
FROM_NAME="${YANDEX_SMTP_FROM_NAME:-Parabol}"
IMAP_SERVER="${YANDEX_KEYCHAIN_IMAP_SERVER:-imap.yandex.ru}"
SMTP_SERVER="${YANDEX_SMTP_SERVER:-smtp.yandex.ru}"
SMTP_PORT="${YANDEX_SMTP_PORT:-465}"
LOGIN_KEYCHAIN="${YANDEX_KEYCHAIN_PATH:-$HOME/Library/Keychains/login.keychain-db}"
OUT_FILE="${YANDEX_SMTP_ENV_FILE:-dev/mail.smtp.env}"

find_password() {
  local password

  if [[ -r "$LOGIN_KEYCHAIN" ]]; then
    if password=$(/usr/bin/security find-internet-password -s "$IMAP_SERVER" -a "$ACCOUNT" -w "$LOGIN_KEYCHAIN" 2>/dev/null); then
      printf '%s' "$password"
      return 0
    fi
  fi

  if password=$(/usr/bin/security find-internet-password -s "$SMTP_SERVER" -a "$ACCOUNT" -w 2>/dev/null); then
    printf '%s' "$password"
    return 0
  fi

  if password=$(/usr/bin/security find-internet-password -s "$IMAP_SERVER" -a "$ACCOUNT" -w 2>/dev/null); then
    printf '%s' "$password"
    return 0
  fi

  while IFS= read -r keychain; do
    if password=$(/usr/bin/security find-internet-password -s "$IMAP_SERVER" -a "$ACCOUNT" -w "$keychain" 2>/dev/null); then
      printf '%s' "$password"
      return 0
    fi

    if password=$(/usr/bin/security find-internet-password -s "$SMTP_SERVER" -a "$ACCOUNT" -w "$keychain" 2>/dev/null); then
      printf '%s' "$password"
      return 0
    fi
  done < <(find "$HOME/Library/Keychains" -name keychain-2.db -type f 2>/dev/null)

  return 1
}

password="$(find_password || true)"
if [[ -z "$password" ]]; then
  cat >&2 <<EOF
Could not read Yandex password from macOS Keychain.
Tried internet password items for:
- server: $IMAP_SERVER, account: $ACCOUNT, keychain: $LOGIN_KEYCHAIN
- server: $SMTP_SERVER, account: $ACCOUNT
- Local Items keychains under $HOME/Library/Keychains

Check Keychain Access or create a separate SMTP/app-password internet item.
EOF
  exit 1
fi

strict_url_encode='process.stdout.write(encodeURIComponent(process.argv[1]).replace(/[!'\''()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`))'
encoded_account="$(node -e "$strict_url_encode" "$ACCOUNT")"
encoded_password="$(node -e "$strict_url_encode" "$password")"

mkdir -p "$(dirname "$OUT_FILE")"
umask 077
{
  printf 'MAIL_PROVIDER=smtp\n'
  printf "MAIL_FROM='%s <%s>'\n" "$FROM_NAME" "$ACCOUNT"
  printf "MAIL_SMTP_URL='smtps://%s:%s@%s:%s/?pool=true'\n" "$encoded_account" "$encoded_password" "$SMTP_SERVER" "$SMTP_PORT"
  printf 'MAIL_SMTP_DEBUG=true\n'
} > "$OUT_FILE"

printf 'Wrote %s for %s (password and SMTP URL were not printed).\n' "$OUT_FILE" "$ACCOUNT"
