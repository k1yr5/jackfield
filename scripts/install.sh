#!/bin/sh
# jackfield installer — download the single-file bundle and put it on this machine.
#
# Usage:
#   sh scripts/install.sh --help
#     Prints the usage, environment variables and examples, then exits 0.
#
#   sh scripts/install.sh
#     Installs /usr/local/bin/jackfield (mode 0755) when /usr/local/bin is writable, for example
#     as root; otherwise installs ./jackfield.js in the current directory.
#
#   DEST=/usr/local/bin/jackfield sh scripts/install.sh
#     Installs to that path (parent directories are created). If DEST is an existing directory
#     or ends with "/", the file is placed inside it as jackfield.js. An existing destination that
#     is not a regular file (a device, FIFO or socket) is refused before anything is downloaded.
#
#   VERSION=v0.1.0 sh scripts/install.sh
#     Downloads jackfield.js from that tag or branch (default: main). VERSION may contain only
#     letters, digits, '.', '_' and '-' (no slashes or '..').
#
#   SHA256=<64 hex characters> sh scripts/install.sh
#     Verifies the downloaded file against that SHA-256 digest before running or installing it;
#     a mismatch stops the install without executing the download and leaves any existing file
#     untouched. Needs sha256sum, shasum or openssl. Take the digest from a release or build you
#     trust.
#
#   curl -fsSLo install.sh https://raw.githubusercontent.com/k1yr5/jackfield/main/scripts/install.sh
#   less install.sh && sh install.sh
#     Save the script, read it, then run it rather than piping curl straight into sh.
#
# Requires Node.js 22.5 or newer on PATH and curl or wget. Only jackfield.js is downloaded; there
# is no npm install and no build step. Transient network failures are retried a few times before
# giving up (curl: --retry 3; GNU wget: --tries=3); a failed download never replaces an existing
# install. A truncated or corrupt download that does not start on this Node.js is refused before
# anything is written: the verified file is run with "--version" and must print exactly one line,
# "jackfield x.y.z" (with --experimental-sqlite added on Node versions that still need it for
# node:sqlite). Extra output or a version with trailing junk is rejected too.
# On Node 22.5-22.12 and 23.0-23.3, node:sqlite still needs the
# --experimental-sqlite flag, so the next-steps output below includes it for those versions
# (Node 22.13+, 23.4+ and 24+ need no flag). In those hints the installed path is shell-quoted
# when it contains whitespace, characters a shell would expand, or "=" (which would turn a bare
# name like jack=field into an assignment), so the commands can be copied as-is.

set -eu

REPO="k1yr5/jackfield"
VERSION="${VERSION:-main}"

say() {
	printf '%s\n' "$*"
}

fail() {
	printf 'install.sh: %s\n' "$*" >&2
	exit 1
}

# Print a path for the copy-paste commands in the next steps. Ordinary paths stay bare; anything
# with whitespace, quotes, a dollar sign, "=" or another shell metacharacter is wrapped in single
# quotes, with each single quote written as '\'' so the quoted word stays closed and reopens
# around it. Single quotes keep every other character literal, including "$", backticks and "!"
# (double quotes would let an interactive bash expand "!" from history when the hint is pasted).
# "=" is never left bare: a relative command name such as jack=field would otherwise be read as a
# variable assignment followed by a command called "--demo". Relative targets were already given
# a "./" prefix above; the "-" case stays here as a safeguard so the shell never mistakes the
# command name for an option.
quote_target() {
	case "$1" in
		-*) set -- "./$1" ;;
	esac
	case "$1" in
		'' | *[!A-Za-z0-9._/@:+-]*)
			printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
			;;
		*)
			printf '%s' "$1"
			;;
	esac
}

# ---------- 0. Validate VERSION (one path segment in the download URL) ----------
usage() {
	cat <<'EOF'
Usage: sh install.sh [--help]

Downloads the single-file jackfield.js bundle and installs it on this machine.
Requires Node.js 22.5 or newer on PATH and curl or wget. No npm install, no build step.

Options:
  -h, --help    Show this help and exit.

Environment:
  DEST          Destination file, or an existing directory / a path ending in "/" to receive
                jackfield.js. Default: /usr/local/bin/jackfield when that directory is writable
                (for example as root), otherwise ./jackfield.js in the current directory.
  VERSION       Tag or branch to download (default: main). Letters, digits, '.', '_' and '-'.
  SHA256        Expected SHA-256 digest (64 hex characters) of jackfield.js; a mismatch stops
                the install and leaves any existing file untouched. Needs sha256sum, shasum or
                openssl.

Examples:
  sh install.sh
  DEST=/usr/local/bin/jackfield sh install.sh
  VERSION=v0.1.0 sh install.sh
  SHA256=<64 hex characters> sh install.sh

After installing, run "jackfield --demo" to try the simulated engines, or "jackfield --help"
for all options. To run it as a service, see
https://github.com/k1yr5/jackfield/blob/main/packaging/jackfield.service
EOF
}

case "${1:-}" in
	-h | --help)
		usage
		exit 0
		;;
	'') ;;
	*) fail "unknown option '$1' (try --help)." ;;
esac

case "$VERSION" in
	'' | . | .. | *..* | *[!A-Za-z0-9._-]*)
		fail "VERSION must be a tag or branch name made of letters, digits, '.', '_' or '-' (got '$VERSION')."
		;;
esac

# Optional SHA-256 digest of the expected jackfield.js (checked after the download).
sha_expected=""
if [ -n "${SHA256:-}" ]; then
	sha_expected="$(printf '%s' "$SHA256" | tr '[:upper:]' '[:lower:]')"
	case "$sha_expected" in
		*[!0-9a-f]*) fail "SHA256 must be exactly 64 hexadecimal characters." ;;
	esac
	[ "${#sha_expected}" -eq 64 ] || fail "SHA256 must be exactly 64 hexadecimal characters."
fi

# ---------- 1. Node.js 22.5 or newer ----------
command -v node >/dev/null 2>&1 || fail "Node.js 22.5 or newer is required, but 'node' was not found in PATH."

node_version="$(node -v 2>/dev/null || true)"
node_version="${node_version#v}"
case "$node_version" in
	*.*) ;;
	*) fail "could not read the Node.js version from 'node -v' (got 'v$node_version')." ;;
esac
node_major="${node_version%%.*}"
node_rest="${node_version#*.}"
node_minor="${node_rest%%.*}"
case "$node_major" in
	'' | *[!0-9]*) fail "could not read the Node.js version from 'node -v' (got 'v$node_version')." ;;
esac
case "$node_minor" in
	'' | *[!0-9]*) fail "could not read the Node.js version from 'node -v' (got 'v$node_version')." ;;
esac
if [ "$node_major" -lt 22 ] || { [ "$node_major" -eq 22 ] && [ "$node_minor" -lt 5 ]; }; then
	fail "Node.js 22.5 or newer is required, found v$node_version."
fi

# node:sqlite was added in Node 22.5, but until Node 22.13 (and separately until Node 23.4 on the
# 23.x line) it only loads with a flag. Remember that so the next steps we print actually work
# on the Node version we just found.
node_needs_sqlite_flag=0
if { [ "$node_major" -eq 22 ] && [ "$node_minor" -lt 13 ]; } || { [ "$node_major" -eq 23 ] && [ "$node_minor" -lt 4 ]; }; then
	node_needs_sqlite_flag=1
fi

# ---------- 2. Resolve the destination file ----------
if [ -z "${DEST:-}" ]; then
	if [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
		DEST="/usr/local/bin/jackfield"
	else
		DEST="./jackfield.js"
	fi
fi

case "$DEST" in
	*/) target="${DEST}jackfield.js" ;;
	*)
		if [ -d "$DEST" ]; then
			target="$DEST/jackfield.js"
		else
			target="$DEST"
		fi
		;;
esac
[ -n "$target" ] || fail "DEST is empty."
[ ! -d "$target" ] || fail "destination '$target' is a directory; pass a file path or a directory ending in '/'."
# Never replace a device, FIFO, socket or other special file (for example DEST=/dev/null).
if [ -e "$target" ] && [ ! -f "$target" ]; then
	fail "destination '$target' exists and is not a regular file; refusing to overwrite it."
fi
# Any relative destination (with or without a "/" in it) is normalized to "./..." once, here, so
# it can never be mistaken for an option by dirname, mktemp, the downloader, chmod or mv further
# down. The same prefix is what the next-steps commands show: a bare relative name such as
# jack=field or jackfield would otherwise be looked up on PATH instead of run from this directory.
case "$target" in
	*/*) ;;
	*) target="./$target" ;;
esac

target_dir="$(dirname "$target")"
mkdir -p "$target_dir" 2>/dev/null || fail "cannot create directory '$target_dir'."
[ -w "$target_dir" ] || fail "directory '$target_dir' is not writable; pass DEST=<writable path> or run with the needed permissions."

# ---------- 3. Download jackfield.js ----------
url="https://raw.githubusercontent.com/$REPO/$VERSION/jackfield.js"
# Prefer a private, unpredictable temp file next to the destination so a pre-created symlink in a
# shared directory cannot redirect the download; fall back to a PID-based name where mktemp is
# unavailable. The file is always replaced into place with one mv, never written through a link.
tmp=""
cleanup() {
	[ -z "$tmp" ] || rm -f "$tmp"
}
trap cleanup 0
trap 'cleanup; exit 129' HUP
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

if command -v mktemp >/dev/null 2>&1; then
	tmp="$(mktemp "${target}.tmp.XXXXXX" 2>/dev/null)" || tmp=""
fi
if [ -z "$tmp" ]; then
	# No usable mktemp: create the temp file here with noclobber redirection (an exclusive open).
	# If a file or symlink already sits at that name, the shell refuses to open it and the next
	# suffix is tried, so a pre-created link in a shared directory can never receive the download.
	tmp_try=0
	while [ "$tmp_try" -lt 5 ]; do
		candidate="${target}.tmp.$$.$tmp_try"
		if (set -C; : >"$candidate") 2>/dev/null; then
			tmp="$candidate"
			break
		fi
		tmp_try=$((tmp_try + 1))
	done
	[ -n "$tmp" ] || fail "cannot create a temporary file next to '$target'."
fi

say "Downloading $url"
if command -v curl >/dev/null 2>&1; then
	# --retry covers transient 5xx/429 responses and timeouts; 404/403 still fail immediately.
	# --speed-limit/--speed-time abort a transfer that stalls mid-body (below 1 KB/s for 30 s),
	# matching the read timeout GNU wget gets from --timeout=30.
	curl --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 15 \
		--speed-limit 1024 --speed-time 30 --retry 3 --retry-delay 1 -fsSL "$url" -o "$tmp" || fail "download failed: $url"
elif command -v wget >/dev/null 2>&1; then
	# GNU wget can refuse plain-HTTP redirects; BusyBox wget does not have that option and has no
	# --tries flag, so only GNU wget gets the retry options. Options come before the URL so strict
	# option parsers (for example under POSIXLY_CORRECT) never mistake -O for a second URL.
	if wget --help 2>&1 | grep -q -e '--https-only'; then
		wget --https-only --tries=3 --timeout=30 -q -O "$tmp" "$url" || fail "download failed: $url"
	else
		wget -q -O "$tmp" "$url" || fail "download failed: $url"
	fi
else
	fail "curl or wget is required to download jackfield.js."
fi

[ -s "$tmp" ] || fail "the downloaded file is empty."
head -n 1 "$tmp" | grep -q '^#!.*node' || fail "the downloaded file does not look like jackfield.js (missing node shebang)."

# Check an optional SHA-256 digest BEFORE running the downloaded file. The digest is the
# out-of-band trust anchor, so a download that does not match it must never be executed, even
# for a harmless-looking "--version" probe; a mismatch leaves any existing install untouched.
if [ -n "${sha_expected:-}" ]; then
	if command -v sha256sum >/dev/null 2>&1; then
		# Hash standard input, not the path: GNU sha256sum prefixes its output with "\" and escapes
		# the name when the path contains a backslash or newline, which would corrupt field 1.
		sha_actual="$(sha256sum <"$tmp" 2>/dev/null | awk '{print $1}')" || fail "could not compute the SHA-256 digest."
	elif command -v shasum >/dev/null 2>&1; then
		sha_actual="$(shasum -a 256 <"$tmp" 2>/dev/null | awk '{print $1}')" || fail "could not compute the SHA-256 digest."
	elif command -v openssl >/dev/null 2>&1; then
		sha_actual="$(openssl dgst -sha256 <"$tmp" 2>/dev/null | awk '{print $NF}')" || fail "could not compute the SHA-256 digest."
	else
		fail "SHA256 was set, but none of sha256sum, shasum or openssl is available to verify the download."
	fi
	sha_actual="$(printf '%s' "$sha_actual" | tr '[:upper:]' '[:lower:]')"
	[ "$sha_actual" = "$sha_expected" ] || fail "SHA-256 mismatch for $url: expected $sha_expected, got ${sha_actual:-nothing}."
	say "SHA-256 verified."
fi

# Run the downloaded bundle before installing it. A truncated, corrupt or otherwise unusable file
# is refused here, so it can never replace a working install. Versions of Node that still gate
# node:sqlite behind a flag get that flag so a valid bundle is not rejected there.
if [ "$node_needs_sqlite_flag" -eq 1 ]; then
	bundle_version="$(node --experimental-sqlite "$tmp" --version 2>/dev/null || true)"
else
	bundle_version="$(node "$tmp" --version 2>/dev/null || true)"
fi
bundle_line="$(printf '%s\n' "$bundle_version" | head -n 1)"
if [ "$bundle_version" != "$bundle_line" ] \
	|| ! printf '%s\n' "$bundle_version" | grep -Eq '^jackfield [0-9]+\.[0-9]+\.[0-9]+$'; then
	fail "the downloaded file did not start on Node.js v$node_version (expected one line 'jackfield x.y.z' from --version, got '$(printf '%.80s' "${bundle_version:-nothing}")'); nothing was installed."
fi
say "Verified bundle: $bundle_version"

# mktemp files are created 0600, so set the installed mode explicitly: executable and readable by
# other local users (for example a root install into /usr/local/bin). The temp file is removed.
chmod 0755 "$tmp" 2>/dev/null || fail "cannot make '$tmp' executable."
mv -f "$tmp" "$target" || fail "cannot write '$target'."

say "Installed jackfield ($VERSION) to $target"
say ""
shown_target="$(quote_target "$target")"
say "Next steps:"
if [ "$node_needs_sqlite_flag" -eq 1 ]; then
	say "  Node v$node_version loads node:sqlite only with --experimental-sqlite."
	say "  Node 22.13+, 23.4+ and 24+ need no flag; the commands below include it for this Node version."
	say "  node --experimental-sqlite $shown_target --demo        try the built-in simulated engines"
	say "  node --experimental-sqlite $shown_target              start on http://127.0.0.1:4340 (use --port, --host, --data or --token as needed)"
	say "  node --experimental-sqlite $shown_target --help       all options"
else
	say "  $shown_target --demo        try the built-in simulated engines"
	say "  $shown_target              start on http://127.0.0.1:4340 (use --port, --host, --data or --token as needed)"
	say "  $shown_target --help        all options"
fi
say ""
say "Data (SQLite database and artifacts) is stored in ./jackfield-data unless you pass --data <dir>."
say "To run it as a service, see https://github.com/k1yr5/jackfield/blob/main/packaging/jackfield.service"
