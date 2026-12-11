#!/bin/sh
#
# Compiles every translation in the applet's po/ directory into the place the
# applet binds its text domain to, and removes them again on request.
#
# Both install paths call this rather than carrying a copy of it: the
# directory here and the one lib/gettext.js binds to have to be the same
# directory, and that is easier to keep true in one file than in three.
#
# Usage: install-translations.sh install|uninstall [locale-root]

set -eu

UUID=cinnamon-powertoys@geraldo-netto
ACTION=${1:-install}
LOCALE_DIR=${2:-${XDG_DATA_HOME:-$HOME/.local/share}/locale}
SOURCE_ROOT=$(cd "$(dirname "$0")/.." && pwd)
PO_DIR=$SOURCE_ROOT/files/$UUID/po

case "$ACTION" in
    install|uninstall) ;;
    *)
        echo "usage: install-translations.sh install|uninstall [locale-root]" >&2
        exit 2;;
esac

# A standalone catalogue update is the same deployment transaction as an
# applet install. When called by install.sh or uninstall.sh this validates and
# reuses their inherited lock; otherwise the locale root identifies the applet
# target whose catalogues are being changed.
. "$SOURCE_ROOT/tools/deployment-lock.sh"
DEPLOYMENT_TARGET=$(dirname "$LOCALE_DIR")/cinnamon/applets/$UUID
acquire_deployment_lock "$DEPLOYMENT_TARGET"

# Nothing of this domain installed is nothing to remove, and no reason to
# create the locale root or anything in it.
if [ "$ACTION" = uninstall ]; then
    installed_any=no
    for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
        if [ -f "$mo" ]; then
            installed_any=yes
            break
        fi
    done
    [ "$installed_any" = yes ] || exit 0
fi

if [ "$ACTION" = install ]; then
    has_sources=no
    for po in "$PO_DIR"/*.po; do
        if [ -f "$po" ]; then
            has_sources=yes
            break
        fi
    done

    if [ "$has_sources" = yes ] && ! command -v msgfmt > /dev/null 2>&1; then
        echo "msgfmt not found, skipping translations (install the gettext package)" >&2
        exit 0
    fi
fi

STAGING=
BACKUP=
BACKUP_READY=no
BACKUP_RETAINED=no
COMMITTED=no

cleanup() {
    status=$?
    trap - EXIT HUP INT TERM
    set +e

    if [ "$COMMITTED" != yes ] && [ "$BACKUP_READY" = yes ] &&
            [ -n "$BACKUP" ] && [ -d "$BACKUP" ]; then
        rollback_status=0
        # Remove every catalogue this failed transaction may have published,
        # then restore the exact set that existed before it began.
        for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
            [ -f "$mo" ] || continue
            rm -f -- "$mo" || rollback_status=1
        done
        for old in "$BACKUP"/*.mo; do
            [ -f "$old" ] || continue
            language=$(basename "$old" .mo)
            target="$LOCALE_DIR/$language/LC_MESSAGES"
            mkdir -p "$target" || rollback_status=1
            cp -f -- "$old" "$target/$UUID.mo" || rollback_status=1
        done
        if [ "$rollback_status" -ne 0 ]; then
            echo "could not restore every previous translation; backup retained at $BACKUP" >&2
            BACKUP_RETAINED=yes
            status=1
        fi
    fi

    [ -n "$STAGING" ] && rm -rf -- "$STAGING"
    if [ "$BACKUP_RETAINED" != yes ] && [ -n "$BACKUP" ]; then
        rm -rf -- "$BACKUP"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Back up this domain only. The locale directories also contain every other
# application's catalogues and are never replaced wholesale.
backup_catalogues() {
    BACKUP=$(mktemp -d "$LOCALE_DIR/.${UUID}.backup.XXXXXX")
    for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
        [ -f "$mo" ] || continue
        language=$(basename "$(dirname "$(dirname "$mo")")")
        cp -f -- "$mo" "$BACKUP/$language.mo"
    done
    BACKUP_READY=yes
}

# Removal is the same transaction as publication. Catalogues are removed one
# at a time, so a failure or a signal after the first would otherwise leave
# whichever languages had not been reached yet; the rollback trap restores the
# complete previous set instead. Only ever this applet's own catalogue, never
# the directory it sits in: every other application keeps its own there too.
if [ "$ACTION" = uninstall ]; then
    backup_catalogues
    removed=0
    for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
        [ -f "$mo" ] || continue
        rm -f -- "$mo"
        removed=$((removed + 1))
    done
    COMMITTED=yes
    echo "removed $removed compiled translation(s)"
    exit 0
fi

installed=0
mkdir -p "$LOCALE_DIR"
STAGING=$(mktemp -d "$LOCALE_DIR/.${UUID}.stage.XXXXXX")

# Compile the complete desired set before touching any installed catalogue.
# A broken language therefore cannot publish the valid languages before it.
for po in "$PO_DIR"/*.po; do
    # No translations yet is the normal case, not a failure.
    [ -f "$po" ] || continue
    language=$(basename "$po" .po)
    compiled="$STAGING/$language.mo"
    if ! msgfmt -o "$compiled" "$po"; then
        echo "could not compile $po" >&2
        exit 1
    fi
    chmod 0644 "$compiled"
    installed=$((installed + 1))
done

backup_catalogues

# STAGING is inside LOCALE_DIR, so each move is a same-filesystem atomic
# rename. The rollback trap covers a later publish or prune failure.
for compiled in "$STAGING"/*.mo; do
    [ -f "$compiled" ] || continue
    language=$(basename "$compiled" .mo)
    target="$LOCALE_DIR/$language/LC_MESSAGES"
    mkdir -p "$target"
    mv -f -- "$compiled" "$target/$UUID.mo"
done

# Keep the locale tree in step with po/. A language removed or renamed in the
# source has no loop iteration above, so overwriting current catalogues alone
# would leave its old translation installed forever. Match by language and
# remove only this gettext domain; every other application's catalogue in the
# same LC_MESSAGES directory is left alone.
for mo in "$LOCALE_DIR"/*/LC_MESSAGES/"$UUID.mo"; do
    [ -f "$mo" ] || continue
    language=$(basename "$(dirname "$(dirname "$mo")")")
    [ -f "$PO_DIR/$language.po" ] || rm -f -- "$mo"
done

if [ "$installed" -gt 0 ]; then
    echo "installed $installed translation(s) into $LOCALE_DIR"
fi

# Nothing that can fail follows this assignment. A failure before it restores
# the backup; reaching it makes the catalogue set the committed one.
COMMITTED=yes
