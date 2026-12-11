#!/bin/sh
# Exact Cinnamon xlet membership and live-source state from D-Bus replies.

cinnamon_xlet_running() {
    cinnamon_xlet_uuid=${1:-}
    [ -n "$cinnamon_xlet_uuid" ] || return 2
    cinnamon_xlet_reply=$(gdbus call --session \
        --dest org.Cinnamon \
        --object-path /org/Cinnamon \
        --method org.Cinnamon.GetRunningXletUUIDs applet 2>/dev/null) || return 2

    POWERTOYS_RUNNING_XLETS=$cinnamon_xlet_reply \
    POWERTOYS_XLET_UUID=$cinnamon_xlet_uuid \
    python3 -c '
import ast
import os
import re
import sys

try:
    text = os.environ["POWERTOYS_RUNNING_XLETS"]
    text = re.sub(r"^\(\s*@as\s+", "(", text, count=1)
    value = ast.literal_eval(text)
    if not isinstance(value, tuple) or len(value) != 1:
        raise ValueError("unexpected result tuple")
    uuids = value[0]
    if not isinstance(uuids, (list, tuple)) or not all(isinstance(v, str) for v in uuids):
        raise ValueError("unexpected UUID array")
except (KeyError, SyntaxError, ValueError):
    sys.exit(2)

# Cinnamon lists an applet enabled regardless of its version check as !UUID
# (appletManager strips the mark for real_uuid); it is the same applet.
uuid = os.environ["POWERTOYS_XLET_UUID"]
sys.exit(0 if uuid in uuids or "!" + uuid in uuids else 1)
'
    cinnamon_xlet_status=$?
    [ "$cinnamon_xlet_status" -le 2 ] || cinnamon_xlet_status=2
    return "$cinnamon_xlet_status"
}

# The source directory carried by a live applet instance. Unlike
# GetRunningXletUUIDs, this does not treat an enabled definition whose applet
# is still null as a running xlet.
#
# Returns 0 with the normalized path, 1 when no instance exists, 2 when
# Cinnamon's answer cannot be observed safely, and 3 when Cinnamon refused to
# evaluate at all. A refusal is a well-formed `(false, '')` reply - a session
# whose Eval interface is disabled - and is not a broken session, so callers
# fall back to evidence that needs no Eval. An exception is not a refusal:
# Cinnamon serializes it into a nonempty diagnostic, `(false, '{}')` and the
# like, and the query failing is an observation failure like any other.
cinnamon_xlet_live_path() {
    cinnamon_live_uuid=${1:-}
    [ -n "$cinnamon_live_uuid" ] || return 2
    cinnamon_live_json_uuid=$(POWERTOYS_XLET_UUID=$cinnamon_live_uuid python3 -c '
import json
import os
print(json.dumps(os.environ["POWERTOYS_XLET_UUID"]))
') || return 2
    cinnamon_live_reply=$(gdbus call --session \
        --dest org.Cinnamon \
        --object-path /org/Cinnamon \
        --method org.Cinnamon.Eval \
        "(function () { let manager = imports.ui.appletManager; let uuid = $cinnamon_live_json_uuid; let definition = manager.definitions.find(item => item && item.real_uuid === uuid && item.applet); return definition && definition.applet._meta ? definition.applet._meta.path : null; })()" \
        2>/dev/null) || return 2

    POWERTOYS_EVAL_RESULT=$cinnamon_live_reply python3 -c '
import ast
import json
import os
import re
import sys

raw = os.environ["POWERTOYS_EVAL_RESULT"]
match = re.fullmatch(r"\(true,\s*(.+)\)\s*", raw, re.S)
if match is None:
    refused = re.fullmatch(r"\(false,\s*(.*)\)\s*", raw, re.S)
    try:
        diagnostic = ast.literal_eval(refused.group(1)) if refused else None
    except (SyntaxError, ValueError):
        diagnostic = None
    # Only an empty answer is the interface saying no; anything else is an
    # exception from the query itself.
    sys.exit(3 if diagnostic == "" else 2)
try:
    encoded = ast.literal_eval(match.group(1))
    path = json.loads(encoded)
except (SyntaxError, TypeError, ValueError):
    sys.exit(2)
if path is None:
    sys.exit(1)
if not isinstance(path, str) or not path:
    sys.exit(2)
print(os.path.realpath(path))
'
    cinnamon_live_status=$?
    [ "$cinnamon_live_status" -le 3 ] || cinnamon_live_status=2
    return "$cinnamon_live_status"
}

# Cinnamon's own report of an applet load, for a session that refuses Eval.
#
# ReloadXlet returns before the load runs. When it finishes, Cinnamon emits
# XletAddedComplete(success, uuid), and success is true only once every enabled
# instance of the applet was created; a failed initialization says false. It
# says nothing about where the files came from, and it says true for an applet
# with no enabled instance at all, so a caller still needs membership for the
# second. The signal is only seen by a watcher that is listening before the
# reload is asked for, which is what this starts.
#
#   cinnamon_xlet_watch_start FILE   0 when listening, 2 when it cannot be
#   cinnamon_xlet_watch_stop
#   cinnamon_xlet_load_result FILE UUID
#        0 loaded, 1 the load failed, 3 nothing reported yet, 2 unreadable
CINNAMON_XLET_WATCH_PID=
cinnamon_xlet_watch_start() {
    cinnamon_watch_file=${1:-}
    [ -n "$cinnamon_watch_file" ] || return 2
    : > "$cinnamon_watch_file" || return 2
    # The watcher is not part of any lock the caller holds.
    gdbus monitor --session --dest org.Cinnamon --object-path /org/Cinnamon \
        > "$cinnamon_watch_file" 2>/dev/null 8>&- 9>&- &
    CINNAMON_XLET_WATCH_PID=$!
    # The name-owner line follows a round trip to the bus made after the
    # subscription, so a signal emitted from here on is recorded.
    cinnamon_watch_attempts=0
    while [ "$cinnamon_watch_attempts" -lt 50 ]; do
        if grep -q '^The name org\.Cinnamon ' "$cinnamon_watch_file" 2>/dev/null; then
            return 0
        fi
        kill -0 "$CINNAMON_XLET_WATCH_PID" 2>/dev/null || break
        cinnamon_watch_attempts=$((cinnamon_watch_attempts + 1))
        sleep 0.02
    done
    cinnamon_xlet_watch_stop
    return 2
}

cinnamon_xlet_watch_stop() {
    [ -n "$CINNAMON_XLET_WATCH_PID" ] || return 0
    kill "$CINNAMON_XLET_WATCH_PID" 2>/dev/null || :
    wait "$CINNAMON_XLET_WATCH_PID" 2>/dev/null || :
    CINNAMON_XLET_WATCH_PID=
}

cinnamon_xlet_load_result() {
    [ -n "${1:-}" ] && [ -n "${2:-}" ] || return 2
    POWERTOYS_WATCH_FILE=$1 POWERTOYS_XLET_UUID=$2 python3 -c '
import ast
import os
import re
import sys

uuid = os.environ["POWERTOYS_XLET_UUID"]
pattern = re.compile(
    r"^/org/Cinnamon: org\.Cinnamon\.XletAddedComplete \((true|false), (.*)\)\s*$")
result = 3
try:
    with open(os.environ["POWERTOYS_WATCH_FILE"], encoding="utf-8") as watch:
        for line in watch:
            match = pattern.match(line)
            if match is None:
                continue
            name = ast.literal_eval(match.group(2))
            # The force-enabled spelling is the same applet.
            if name in (uuid, "!" + uuid):
                result = 0 if match.group(1) == "true" else 1
except (OSError, SyntaxError, TypeError, ValueError):
    sys.exit(2)
sys.exit(result)
'
    cinnamon_load_status=$?
    [ "$cinnamon_load_status" -le 3 ] || cinnamon_load_status=2
    return "$cinnamon_load_status"
}
