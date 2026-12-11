#!/bin/sh
# Shared non-blocking lock for every transaction that mutates one applet target.

# The file whose lock stands for one applet target, beside the target itself.
deployment_lock_path() {
    printf '%s/.%s.deployment.lock' "$(dirname "$1")" "$(basename "$1")"
}

# device:inode of a path, following links, or nothing when it cannot be read.
deployment_lock_identity() {
    stat -L -c '%d:%i' -- "$1" 2>/dev/null
}

acquire_deployment_lock() {
    deployment_target=${1:-}
    [ -n "$deployment_target" ] || {
        echo "deployment lock requires a target" >&2
        return 2
    }
    deployment_lock_file=$(deployment_lock_path "$deployment_target")

    # The top-level installer passes its held descriptor to the translation
    # publisher. What is inherited is decided by the descriptor, not by the
    # name in the environment: fd 9 has to be open on this target's own lock
    # file - the same file, however the target was spelled - and the lock on
    # it has to be this process's to take, which it is only when fd 9 shares
    # the holder's open file.
    if [ -n "${POWERTOYS_DEPLOYMENT_LOCK_HELD:-}" ]; then
        deployment_held=$(deployment_lock_identity /dev/fd/9)
        deployment_wanted=$(deployment_lock_identity "$deployment_lock_file")
        if [ -z "$deployment_held" ] || [ "$deployment_held" != "$deployment_wanted" ]; then
            echo "the inherited deployment lock belongs to $POWERTOYS_DEPLOYMENT_LOCK_HELD, not $deployment_target" >&2
            return 1
        fi
        if flock -n 9 2>/dev/null; then
            return 0
        fi
        echo "deployment lock state for $deployment_target is invalid" >&2
        return 1
    fi

    command -v flock >/dev/null 2>&1 || {
        echo "flock is required to change $deployment_target safely" >&2
        return 1
    }

    mkdir -p "$(dirname "$deployment_target")"
    # `command` keeps a failed redirection on exec from ending the shell
    # before this can say why.
    { command exec 9>>"$deployment_lock_file"; } 2>/dev/null || {
        echo "cannot open the deployment lock for $deployment_target" >&2
        return 1
    }
    if ! flock -n 9; then
        echo "another deployment operation owns $deployment_target; try again later" >&2
        return 1
    fi

    POWERTOYS_DEPLOYMENT_LOCK_HELD=$deployment_lock_file
    export POWERTOYS_DEPLOYMENT_LOCK_HELD
}
