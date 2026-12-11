#!/bin/sh
#
# Installs the Power Toys applet into the current user's Cinnamon applet
# directory. When Cinnamon is running the applet is reloaded in place, so a
# session restart is only needed on the very first install.

set -eu

UUID=cinnamon-powertoys@geraldo-netto
SOURCE_DIR=$(cd "$(dirname "$0")" && pwd)/files/$UUID

# PREFIX and DESTDIR are honoured so `make install` can hand its own settings
# through rather than doing the copy a second time and drifting from this.
PREFIX=${PREFIX:-${XDG_DATA_HOME:-$HOME/.local/share}}
TARGET_DIR=${DESTDIR:-}$PREFIX/cinnamon/applets/$UUID
LOCALE_DIR=${DESTDIR:-}$PREFIX/locale

[ -d "$SOURCE_DIR" ] || { echo "missing $SOURCE_DIR" >&2; exit 1; }

TARGET_PARENT=$(dirname "$TARGET_DIR")
mkdir -p "$TARGET_PARENT"
. "$(dirname "$0")/tools/deployment-lock.sh"
acquire_deployment_lock "$TARGET_DIR"
. "$(dirname "$0")/tools/cinnamon-xlets.sh"

# Build the complete replacement beside the live applet. A failed or
# interrupted copy can then touch only this private directory, not the version
# Cinnamon is currently loading.
STAGING=$(mktemp -d "$TARGET_PARENT/.${UUID}.new.XXXXXX")
BACKUP=
BACKUP_READY=no
SWAPPED=no
COMMITTED=no
ROLLBACK_RELOAD=no
THEME_CHANGED=no
TRANSLATION_BACKUP=
TRANSLATION_BACKUP_READY=no
TRANSLATION_BACKUP_RETAINED=no
WATCH=

# Whether the applet Cinnamon is running is the one just published.
#
#   0  it is, and it was loaded from the expected directory
#   1  it is not running, or it is running from somewhere else
#   2  Cinnamon's answer could not be observed
#   3  it is running, but which files it loaded cannot be observed
#
# Reading an applet's source directory needs org.Cinnamon.Eval, and three is a
# session that refuses it. The refusal used to be indistinguishable from an
# unreachable session, so every upgrade of a running applet there reported
# "the replacement did not start" and rolled itself back over a reload that had
# in fact succeeded. So a refusal falls back to evidence that needs no Eval:
# Cinnamon's own report that the load completed with every enabled instance
# created, recorded by the watcher reload_and_verify starts before asking for
# the reload, and GetRunningXletUUIDs for whether there is an enabled instance
# at all. Membership alone is no proof of a live applet - Cinnamon lists an
# enabled definition whose applet failed to initialize - and neither says from
# where the files came, which the caller then does not claim.
wait_for_running_xlet() {
    expected_source=$1
    attempts=0
    unreported=no
    while [ "$attempts" -lt 5 ]; do
        live_status=0
        running_source=$(cinnamon_xlet_live_path "$UUID") || live_status=$?
        unreported=no
        case "$live_status" in
            0) [ "$running_source" != "$expected_source" ] || return 0 ;;
            1) ;;
            3)
                [ -n "$WATCH" ] || return 2
                load_status=0
                cinnamon_xlet_load_result "$WATCH" "$UUID" || load_status=$?
                case "$load_status" in
                    0)
                        membership=0
                        cinnamon_xlet_running "$UUID" || membership=$?
                        case "$membership" in
                            0) return 3 ;;
                            1) return 1 ;;
                            *) return 2 ;;
                        esac ;;
                    1) return 1 ;;
                    3) unreported=yes ;;
                    *) return 2 ;;
                esac ;;
            *) return 2 ;;
        esac
        attempts=$((attempts + 1))
        [ "$attempts" -ge 5 ] || sleep 0.2
    done
    # A session that refuses Eval and never reported the load has not said
    # whether the applet started.
    if [ "$unreported" = yes ]; then
        return 2
    fi
    return 1
}

discard_watch() {
    cinnamon_xlet_watch_stop
    if [ -n "$WATCH" ]; then
        rm -f -- "$WATCH"
    fi
    WATCH=
}

# Ask Cinnamon to reload the applet, then verify what it runs: the codes are
# wait_for_running_xlet's, and 2 when the reload could not be asked for. The
# load report a refused Eval falls back to is only seen by a watcher already
# listening, so a session that refuses Eval gets one before the request.
reload_and_verify() {
    expected=$1
    command -v gdbus >/dev/null 2>&1 || return 2
    probe_status=0
    cinnamon_xlet_live_path "$UUID" >/dev/null || probe_status=$?
    if [ "$probe_status" -eq 3 ]; then
        WATCH=$(mktemp "${TMPDIR:-/tmp}/.$UUID.watch.XXXXXX") || return 2
        if ! cinnamon_xlet_watch_start "$WATCH"; then
            discard_watch
            return 2
        fi
    fi
    verify_status=0
    if gdbus call --session \
            --dest org.Cinnamon \
            --object-path /org/Cinnamon \
            --method org.Cinnamon.ReloadXlet "$UUID" APPLET >/dev/null 2>&1; then
        wait_for_running_xlet "$expected" || verify_status=$?
    else
        verify_status=2
    fi
    discard_watch
    return "$verify_status"
}

reload_theme() {
    command -v gdbus >/dev/null 2>&1 || return 1
    gdbus call --session \
        --dest org.Cinnamon \
        --object-path /org/Cinnamon \
        --method org.Cinnamon.Eval \
        'imports.ui.main.themeManager._changeTheme();' 2>/dev/null | grep -q '^(true,'
}

backup_translations() {
    TRANSLATION_BACKUP=$(mktemp -d "$TARGET_PARENT/.${UUID}.locale.XXXXXX")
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

cleanup() {
    status=$?
    trap - EXIT HUP INT TERM
    set +e
    restored=no
    discard_watch

    if [ "$COMMITTED" != yes ]; then
        if [ "$BACKUP_READY" = yes ] && [ -n "$BACKUP" ] &&
                { [ -e "$BACKUP" ] || [ -L "$BACKUP" ]; }; then
            rm -rf -- "$TARGET_DIR"
            mv -- "$BACKUP" "$TARGET_DIR" || {
                echo "could not restore previous install from $BACKUP" >&2
                status=1
            }
            if [ -e "$TARGET_DIR" ] || [ -L "$TARGET_DIR" ]; then
                restored=yes
            fi
        elif [ "$SWAPPED" = yes ]; then
            rm -rf -- "$TARGET_DIR"
            restored=yes
        fi
    fi
    if [ "$COMMITTED" != yes ] && [ "$TRANSLATION_BACKUP_READY" = yes ] &&
            ! restore_translations; then
        echo "could not restore every previous translation; backup retained at $TRANSLATION_BACKUP" >&2
        TRANSLATION_BACKUP_RETAINED=yes
        status=1
    fi
    # Theme first and applet second, as on the way forward.
    if [ "$THEME_CHANGED" = yes ] && [ "$restored" = yes ] && ! reload_theme; then
        echo "restored the previous stylesheet but could not reload the theme" >&2
        status=1
    fi
    if [ "$ROLLBACK_RELOAD" = yes ] && [ "$restored" = yes ]; then
        restore_status=0
        reload_and_verify "$TARGET_SOURCE" || restore_status=$?
        if [ "$restore_status" -eq 0 ] || [ "$restore_status" -eq 3 ]; then
            echo "Restored and reloaded the previous applet." >&2
        else
            echo "restored the previous files but could not reload the applet" >&2
            status=1
        fi
    fi
    if [ -n "$STAGING" ] && { [ -e "$STAGING" ] || [ -L "$STAGING" ]; }; then
        rm -rf -- "$STAGING"
    fi
    # A reservation that failed before the live tree was moved is not a
    # backup and must never replace that tree.
    if [ "$BACKUP_READY" != yes ] && [ -n "$BACKUP" ] &&
            { [ -e "$BACKUP" ] || [ -L "$BACKUP" ]; }; then
        rm -rf -- "$BACKUP"
    fi
    if [ "$COMMITTED" = yes ] && [ "$BACKUP_READY" = yes ] && [ -n "$BACKUP" ] &&
            { [ -e "$BACKUP" ] || [ -L "$BACKUP" ]; }; then
        rm -rf -- "$BACKUP"
    fi
    if [ "$TRANSLATION_BACKUP_RETAINED" != yes ] && [ -n "$TRANSLATION_BACKUP" ]; then
        rm -rf -- "$TRANSLATION_BACKUP"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# An existing target might be the source of a live panel instance. Absence is a
# valid answer there; a failed query is not, because publishing a replacement
# without verifying its reload could leave the panel on files that were moved
# away. A genuinely absent target cannot be that live source, so a first install
# does not depend on reaching a Cinnamon session at all.
was_running=no
TARGET_SOURCE=
if [ -z "${DESTDIR:-}" ] &&
        { [ -e "$TARGET_DIR" ] || [ -L "$TARGET_DIR" ]; }; then
    if command -v gdbus >/dev/null 2>&1; then
        command -v python3 >/dev/null 2>&1 || {
            echo "python3 is required to inspect the running Cinnamon applets safely" >&2
            exit 1
        }
        TARGET_SOURCE=$(python3 -c \
            'import os, sys; print(os.path.realpath(sys.argv[1]))' "$TARGET_DIR") || {
            echo "could not resolve the requested applet target" >&2
            exit 1
        }
        if cinnamon_xlet_running "$UUID"; then
            was_running=yes
        else
            running_status=$?
            if [ "$running_status" -ne 1 ]; then
                echo "could not determine whether $UUID is running; install was not changed" >&2
                exit 1
            fi
        fi
    else
        echo "gdbus is required to replace an existing live install safely" >&2
        exit 1
    fi
fi

cp -R "$SOURCE_DIR/." "$STAGING/"
# The modes are stated, not inherited. `cp -R` hands on the working tree's own
# permissions under the caller's umask, so what got installed depended on the
# machine that ran this: a checkout with group-writable files published an
# applet Cinnamon executes that its owner's group could rewrite, and `chmod +x`
# is itself masked, so the helper came out 0700, 0711 or 0775 and never 0755.
# tools/build-package.py states 0644 and 0755 for the same files, for the same
# reason - a mode read off the build machine is not a property of what is being
# published - and these are those modes.
chmod -R a=rX,u+w "$STAGING"
chmod 0755 "$STAGING/powertoys-helper"

# These are the minimum files Cinnamon and the settings loader need. Check the
# staged tree before the first rename, while the old installation is intact.
for required in applet.js metadata.json settings-schema.json powertoys-helper; do
    [ -f "$STAGING/$required" ] || {
        echo "incomplete applet copy: missing $required" >&2
        exit 1
    }
done
for required in lib ui; do
    [ -d "$STAGING/$required" ] || {
        echo "incomplete applet copy: missing $required" >&2
        exit 1
    }
done

# The translation helper has its own transaction, but its successful commit
# precedes runtime verification. Retain the outer operation's prior catalogue
# set so a later applet/theme failure can roll source, CSS and text back as one.
backup_translations

if [ -e "$TARGET_DIR" ] || [ -L "$TARGET_DIR" ]; then
    # A signal trap can run between any two commands. Ignore termination only
    # across the three-command rename window, so cleanup can never mistake the
    # empty mktemp reservation for a completed backup or miss the successful
    # move before BACKUP_READY is recorded.
    trap '' HUP INT TERM
    BACKUP=$(mktemp -d "$TARGET_PARENT/.${UUID}.old.XXXXXX")
    rmdir "$BACKUP"
    mv -- "$TARGET_DIR" "$BACKUP"
    BACKUP_READY=yes
    trap 'exit 1' HUP INT TERM
fi
# Publishing the staged tree and recording that publication are one state
# transition. In particular on a first install there is no backup to reveal
# the rename to cleanup, so a signal between these commands must not leave an
# uncommitted applet visible.
trap '' HUP INT TERM
mv -- "$STAGING" "$TARGET_DIR"
STAGING=
SWAPPED=yes
trap 'exit 1' HUP INT TERM


# A .po in po/ does nothing until it is compiled into the directory the applet
# binds its text domain to.
"$(dirname "$0")/tools/install-translations.sh" install "$LOCALE_DIR"

# A staged install is for building a package, not for using: it must not reach
# into the running session.
if [ -n "${DESTDIR:-}" ]; then
    COMMITTED=yes
    if [ "$BACKUP_READY" = yes ] && [ -n "$BACKUP" ]; then
        rm -rf -- "$BACKUP"
        BACKUP=
        BACKUP_READY=no
    fi
    rm -rf -- "$TRANSLATION_BACKUP"
    TRANSLATION_BACKUP=
    TRANSLATION_BACKUP_READY=no
    # A staged tree is a package payload and has no live applet in it, so the
    # lock excludes nothing once this run has committed - and it is the one
    # thing an install leaves in the staging root that the archive would never
    # carry. Removed last, so every concurrent run was already excluded; the
    # open descriptor keeps this one's hold until the process ends.
    rm -f -- "$TARGET_PARENT/.${UUID}.deployment.lock"
    trap - EXIT HUP INT TERM
    echo "Installed to $TARGET_DIR"
    exit 0
fi

# Reloading an xlet does not drop the stylesheet it loaded, so a rule that was
# changed or deleted goes on applying until the theme is reloaded. The theme
# goes first and the applet second, deliberately: done the other way round the
# two races, and the theme reload can tear down an applet that is still coming
# up and leave it off the panel altogether. The files are already in place by
# now, so the theme reload sees the new stylesheet either way.
#
# Both are registered for rollback before they are asked for, not after a
# verification fails: an interruption once Cinnamon has taken the new theme or
# loaded the new applet would otherwise restore the old files under a runtime
# still running the new ones. Undoing an activation that never happened
# reloads what is already loaded, which costs nothing.
ROLLBACK_RELOAD=$was_running
themed=no
# A session can refuse Eval, hence the note further down when this does not
# work.
THEME_CHANGED=yes
if reload_theme; then
    themed=yes
else
    THEME_CHANGED=no
fi

# Reloading only works once the applet is enabled on a panel; on a first
# install the call fails and the instructions below apply.
#
# The replacement is verified against where it was published, not against
# where the target pointed before: a linked development install resolved to
# its checkout, and the directory that replaced the link does not. The
# previous generation keeps TARGET_SOURCE for its rollback.
REPLACEMENT_SOURCE=$(python3 -c \
    'import os, sys; print(os.path.realpath(sys.argv[1]))' "$TARGET_DIR" 2>/dev/null) ||
    REPLACEMENT_SOURCE=
reloaded=no
verified=no
reload_status=0
reload_and_verify "$REPLACEMENT_SOURCE" || reload_status=$?
case "$reload_status" in
    0) reloaded=yes; verified=yes ;;
    3) reloaded=yes ;;
esac

if [ "$was_running" = yes ] && [ "$reloaded" != yes ]; then
    if [ "$reload_status" -eq 2 ]; then
        echo "could not verify that the replacement started; restoring the previous applet" >&2
    else
        echo "the replacement did not start; restoring the previous applet" >&2
    fi
    exit 1
fi

# Copy, translations and (where there was a live instance) activation have all
# succeeded. Only now can the source backup stop being the rollback path.
COMMITTED=yes
if [ "$BACKUP_READY" = yes ] && [ -n "$BACKUP" ]; then
    rm -rf -- "$BACKUP"
    BACKUP=
    BACKUP_READY=no
fi
rm -rf -- "$TRANSLATION_BACKUP"
TRANSLATION_BACKUP=
TRANSLATION_BACKUP_READY=no
trap - EXIT HUP INT TERM

echo "Installed to $TARGET_DIR"

if [ "$reloaded" = yes ] && [ "$verified" != yes ]; then
    echo
    echo "Note: Cinnamon reported the reloaded applet as started, but it refused"
    echo "org.Cinnamon.Eval, so which files the applet loaded could not be checked."
fi

if [ "$reloaded" = yes ]; then
    if [ "$themed" = yes ]; then
        echo "Reloaded the running applet and the theme, so stylesheet changes are in too."
    else
        echo "Reloaded the running applet."
        echo
        echo "Note: a reload does not drop the old stylesheet. If you changed"
        echo "stylesheet.css, restart Cinnamon (Alt+F2, then r) to see it."
    fi
else
    echo
    echo "Next steps:"
    echo "  1. Restart Cinnamon (Alt+F2, then r) or log out and back in."
    echo "  2. Right click the panel, Applets, and enable \"Power Toys\"."
fi
