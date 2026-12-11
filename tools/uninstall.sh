#!/bin/sh
# Remove the applet without leaving a live instance or a stale panel entry.

set -eu

UUID=cinnamon-powertoys@geraldo-netto
PREFIX=${PREFIX:-${XDG_DATA_HOME:-$HOME/.local/share}}
TARGET_DIR=${DESTDIR:-}$PREFIX/cinnamon/applets/$UUID
SOURCE_ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOCALE_DIR=${DESTDIR:-}$PREFIX/locale
TARGET_PARENT=$(dirname "$TARGET_DIR")

# The root-owned pair that `sudo make install-policy` puts on the system.
# Removing them needs root, which this script does not have and must not ask
# for, so the most it can do is say they are still there - see the end of the
# file. These are the Makefile's HELPER_PATH and POLICY_DIR/POLICY, and
# `make check` holds every copy of that path together.
PRIVILEGED_HELPER=/usr/local/lib/cinnamon-powertoys/powertoys-helper
PRIVILEGED_POLICY=/usr/share/polkit-1/actions/io.github.geraldo-netto.cinnamon-powertoys.policy

. "$SOURCE_ROOT/tools/deployment-lock.sh"
acquire_deployment_lock "$TARGET_DIR"
. "$SOURCE_ROOT/tools/cinnamon-xlets.sh"

reload_theme() {
    command -v gdbus >/dev/null 2>&1 || return 1
    gdbus call --session \
        --dest org.Cinnamon \
        --object-path /org/Cinnamon \
        --method org.Cinnamon.Eval \
        'imports.ui.main.themeManager._changeTheme();' 2>/dev/null | grep -q '^(true,'
}

backup_translations() {
    TRANSLATION_BACKUP=$(mktemp -d "${TMPDIR:-/tmp}/.$UUID.locale.XXXXXX")
    for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
        [ -f "$mo" ] || continue
        language=$(basename "$(dirname "$(dirname "$mo")")")
        cp -f -- "$mo" "$TRANSLATION_BACKUP/$language.mo"
    done
    TRANSLATION_BACKUP_READY=yes
}

restore_translations() {
    restored_status=0
    for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
        [ -f "$mo" ] || continue
        rm -f -- "$mo" || restored_status=1
    done
    for old in "$TRANSLATION_BACKUP"/*.mo; do
        [ -f "$old" ] || continue
        language=$(basename "$old" .mo)
        target="$LOCALE_DIR/$language/LC_MESSAGES"
        mkdir -p "$target" || restored_status=1
        cp -f -- "$old" "$target/$UUID.mo" || restored_status=1
    done
    return "$restored_status"
}

COMMITTED=no
SETTINGS_CHANGED=no
SOURCE_MOVED=no
SOURCE_BACKUP=
TRANSLATION_BACKUP=
TRANSLATION_BACKUP_READY=no
enabled=

cleanup() {
    status=$?
    trap - EXIT HUP INT TERM
    set +e
    assets_restored=yes

    if [ "$COMMITTED" != yes ] && [ "$SOURCE_MOVED" = yes ]; then
        rm -rf -- "$TARGET_DIR"
        if ! mv -- "$SOURCE_BACKUP" "$TARGET_DIR"; then
            echo "could not restore previous applet source from $SOURCE_BACKUP" >&2
            assets_restored=no
        else
            SOURCE_BACKUP=
            SOURCE_MOVED=no
        fi
    fi
    if [ "$COMMITTED" != yes ] && [ "$TRANSLATION_BACKUP_READY" = yes ] &&
            ! restore_translations; then
        echo "could not restore every previous translation; backup retained at $TRANSLATION_BACKUP" >&2
        assets_restored=no
    fi
    if [ "$COMMITTED" != yes ] && [ "$SETTINGS_CHANGED" = yes ]; then
        if [ "$assets_restored" = yes ]; then
            gsettings set org.cinnamon enabled-applets "$enabled" || {
                echo "could not restore the original enabled-applets setting" >&2
                status=1
            }
        else
            echo "the applet remains disabled because its assets could not be restored completely" >&2
            status=1
        fi
    fi

    if [ -n "$SOURCE_BACKUP" ] && [ "$SOURCE_MOVED" != yes ]; then
        rm -rf -- "$SOURCE_BACKUP"
    fi
    if [ -n "$TRANSLATION_BACKUP" ] && [ "$assets_restored" = yes ]; then
        rm -rf -- "$TRANSLATION_BACKUP"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

was_running=no
filtered=

# A package manager works on a filesystem image, not the logged-in user's
# panel configuration or session.
if [ -z "${DESTDIR:-}" ]; then
    for command in gsettings python3 gdbus; do
        command -v "$command" >/dev/null 2>&1 || {
            echo "$command is required to remove the live applet safely" >&2
            exit 1
        }
    done

    if cinnamon_xlet_running "$UUID"; then
        was_running=yes
    else
        running_status=$?
        if [ "$running_status" -ne 1 ]; then
            echo "could not determine whether $UUID is running; uninstall was not changed" >&2
            exit 1
        fi
    fi

    if [ "$was_running" = yes ]; then
        live_status=0
        active_source=$(cinnamon_xlet_live_path "$UUID") || live_status=$?
        # Reading a live applet's source directory needs org.Cinnamon.Eval,
        # which a stock session refuses because `development-tools` is off.
        # That refusal is not a broken session and used to make this refuse to
        # uninstall a running applet at all. The comparison below is a guard
        # against removing a copy at this prefix while a different copy is the
        # one on the panel; unverifiable, it is stated rather than fatal.
        if [ "$live_status" -eq 3 ]; then
            echo "could not check where the running $UUID was loaded from: Cinnamon's Eval interface is off (the org.cinnamon development-tools setting). Removing the copy at $TARGET_DIR" >&2
        elif [ "$live_status" -ne 0 ]; then
            echo "could not determine where the running $UUID was loaded from; uninstall was not changed" >&2
            exit 1
        else
            target_source=$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' \
                "$TARGET_DIR") || {
                echo "could not resolve the requested applet target; uninstall was not changed" >&2
                exit 1
            }
            if [ "$active_source" != "$target_source" ]; then
                echo "$UUID is running from $active_source, not $TARGET_DIR; uninstall was not changed" >&2
                exit 1
            fi
        fi
    fi

    enabled=$(gsettings get org.cinnamon enabled-applets)
    filtered=$(POWERTOYS_ENABLED_APPLETS="$enabled" POWERTOYS_UUID="$UUID" python3 -c '
import ast
import os

raw = os.environ["POWERTOYS_ENABLED_APPLETS"]
if raw.startswith("@as "):
    raw = raw[4:]
entries = ast.literal_eval(raw)
uuid = os.environ["POWERTOYS_UUID"]
# !UUID is the same applet, force-enabled past its version check.
ours = {uuid, "!" + uuid}
print(repr([entry for entry in entries if ours.isdisjoint(entry.split(":"))]))
')
fi

backup_translations

if [ -z "${DESTDIR:-}" ]; then
    if [ "$filtered" != "$enabled" ]; then
        trap '' HUP INT TERM
        gsettings set org.cinnamon enabled-applets "$filtered"
        SETTINGS_CHANGED=yes
        trap 'exit 1' HUP INT TERM
    fi

    if [ "$was_running" = yes ]; then
        attempts=0
        unloaded=no
        while [ "$attempts" -lt 5 ]; do
            if cinnamon_xlet_running "$UUID"; then
                attempts=$((attempts + 1))
                [ "$attempts" -ge 5 ] || sleep 0.2
                continue
            else
                running_status=$?
                if [ "$running_status" -eq 1 ]; then
                    unloaded=yes
                    break
                fi
                echo "could not verify that Cinnamon unloaded $UUID" >&2
                exit 1
            fi
        done
        if [ "$unloaded" != yes ]; then
            echo "Cinnamon did not unload $UUID; installed files were kept" >&2
            exit 1
        fi
    fi
fi

if [ -e "$TARGET_DIR" ] || [ -L "$TARGET_DIR" ]; then
    trap '' HUP INT TERM
    SOURCE_BACKUP=$(mktemp -d "$TARGET_PARENT/.$UUID.uninstall.XXXXXX")
    rmdir "$SOURCE_BACKUP"
    mv -- "$TARGET_DIR" "$SOURCE_BACKUP"
    SOURCE_MOVED=yes
    trap 'exit 1' HUP INT TERM
fi

"$SOURCE_ROOT/tools/install-translations.sh" uninstall \
    "$LOCALE_DIR"

COMMITTED=yes
trap - EXIT HUP INT TERM

# Cinnamon keeps an xlet stylesheet after the xlet itself is unloaded. The
# removal is already committed, so a session that refuses Eval is a restart
# requirement rather than a reason to restore files and re-enable the applet.
if [ -z "${DESTDIR:-}" ]; then
    if reload_theme; then
        echo "reloaded the Cinnamon theme to drop the removed applet stylesheet"
    else
        echo "warning: could not reload the Cinnamon theme; the removed applet stylesheet may remain active until Cinnamon is restarted (Alt+F2, then r) or the next login" >&2
    fi
fi

if [ -n "$SOURCE_BACKUP" ] && ! rm -rf -- "$SOURCE_BACKUP"; then
    echo "warning: applet removed, but source backup remains at $SOURCE_BACKUP" >&2
fi
if ! rm -rf -- "$TRANSLATION_BACKUP"; then
    echo "warning: applet removed, but translation backup remains at $TRANSLATION_BACKUP" >&2
fi
# The staged install's contract: a package image has no live applet for the
# lock to protect, so once this run has committed its lock file is the one
# thing it would leave in the image. Removed last, after every concurrent run
# was already excluded; the open descriptor keeps this one's hold until exit.
if [ -n "${DESTDIR:-}" ]; then
    rm -f -- "$TARGET_PARENT/.$UUID.deployment.lock"
fi
echo "removed $TARGET_DIR"

# What this cannot remove, it names.
#
# The applet is gone, and an admin-authenticated polkit action and the
# root-owned executable it names are still installed - with nothing on screen
# to say so, and nothing left on the panel to remind anybody. Somebody who has
# just uninstalled the applet has said what they want; being told what is still
# there, and the one command that removes it, is the least this owes them.
if [ -z "${DESTDIR:-}" ]; then
    leftover=no
    if [ -e "$PRIVILEGED_HELPER" ] || [ -e "$PRIVILEGED_POLICY" ]; then
        leftover=yes
    fi
    if [ "$leftover" = yes ]; then
        echo
        echo "Note: the privileged helper installed for this applet is still on this system:"
        if [ -e "$PRIVILEGED_HELPER" ]; then
            echo "  $PRIVILEGED_HELPER"
        fi
        if [ -e "$PRIVILEGED_POLICY" ]; then
            echo "  $PRIVILEGED_POLICY"
        fi
        echo "Removing them needs root:  sudo make uninstall-policy"
    fi
fi
