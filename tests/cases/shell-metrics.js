/* What the shell says the menu has room for, and every fallback under it. */

const Harness = imports.harness;

const ShellMetrics = Harness.requireXlet("./lib/shell-metrics.js");

const ACTOR = { name: "applet" };

function fullShell() {
    return {
        layout: {
            findMonitorForActor: actor => {
                Harness.equal(actor, ACTOR, "the applet's own actor picks the monitor");
                return { index: 1, width: 1920 };
            },
            primaryMonitor: { index: 0, width: 1024 },
        },
        actor: ACTOR,
        global: {
            ui_scale: 2,
            stage: {},
            workspace_manager: {
                get_active_workspace: () => ({
                    get_work_area_for_monitor: index => ({ width: 1600 + index }),
                }),
            },
        },
        st: { ThemeContext: { get_for_stage: () => ({ scale_factor: 3 }) } },
        gio: {
            SettingsSchemaSource: { get_default: () => ({ lookup: () => ({}) }) },
            Settings: function () { this.get_double = () => 1.25; },
        },
    };
}

var cases = {};

cases["the constraints come from the work area of the applet's own monitor"] = function () {
    Harness.deepEqual(ShellMetrics.menuConstraints(fullShell()), {
        availableWidth: 1601,
        scaleFactor: 2,
        textScale: 1.25,
    }, "each measurement is taken from the shell that answers");
};

cases["a shell without findMonitorForActor falls back to the primary monitor"] = function () {
    let shell = fullShell();
    delete shell.layout.findMonitorForActor;
    Harness.equal(ShellMetrics.menuConstraints(shell).availableWidth, 1600,
                  "the primary monitor's work area is used instead");
};

cases["a shell without a workspace manager falls back to the monitor width"] = function () {
    let shell = fullShell();
    delete shell.global.workspace_manager;
    Harness.equal(ShellMetrics.menuConstraints(shell).availableWidth, 1920,
                  "the whole monitor is the last width available");
};

cases["a layout manager that throws leaves the width unknown"] = function () {
    let shell = fullShell();
    shell.layout.findMonitorForActor = () => { throw new Error("no such interface"); };
    Harness.equal(ShellMetrics.menuConstraints(shell).availableWidth, 0,
                  "an unanswerable shell reports no width rather than failing");
    Harness.equal(ShellMetrics.menuConstraints({}).availableWidth, 0,
                  "and so does no layout manager at all");
};

cases["a shell with no ui_scale asks the stage's theme context"] = function () {
    let shell = fullShell();
    delete shell.global.ui_scale;
    Harness.equal(ShellMetrics.menuConstraints(shell).scaleFactor, 3,
                  "the theme context is the second source of the multiplier");

    shell.st.ThemeContext.get_for_stage = () => ({ scale_factor: 0 });
    Harness.equal(ShellMetrics.menuConstraints(shell).scaleFactor, 1,
                  "an unscaled desktop is one, not zero");

    shell.st.ThemeContext.get_for_stage = () => { throw new Error("no stage"); };
    Harness.equal(ShellMetrics.menuConstraints(shell).scaleFactor, 1,
                  "a stage St will not answer for is one too");

    shell.global = null;
    Harness.equal(ShellMetrics.menuConstraints(shell).scaleFactor, 1,
                  "and so is a shell with no global at all");
};

cases["a desktop with no interface schema is not magnifying its type"] = function () {
    let shell = fullShell();
    shell.gio.SettingsSchemaSource.get_default = () => ({ lookup: () => null });
    Harness.equal(ShellMetrics.menuConstraints(shell).textScale, 1,
                  "an absent schema is never read");

    shell = fullShell();
    shell.gio.Settings = function () { this.get_double = () => 0; };
    Harness.equal(ShellMetrics.menuConstraints(shell).textScale, 1,
                  "an unset scaling factor is one, not zero");

    shell = fullShell();
    shell.gio.SettingsSchemaSource.get_default = () => { throw new Error("no source"); };
    Harness.equal(ShellMetrics.menuConstraints(shell).textScale, 1,
                  "a settings backend that throws leaves type unmagnified");
};

cases["a schema source that will not answer is still read"] = function () {
    let shell = fullShell();
    shell.gio.SettingsSchemaSource.get_default = () => null;
    Harness.equal(ShellMetrics.menuConstraints(shell).textScale, 1.25,
                  "an unavailable source does not veto the settings read");
};

/*
 * The shape Cinnamon 6.6.9 actually has: Main.layoutManager finds the monitor
 * but has no getWorkAreaForMonitor; the work area belongs to the active
 * workspace, through global.workspace_manager.
 */
function installedShell(monitorWidth, workAreaWidth) {
    return {
        layout: {
            findMonitorForActor: () => ({ index: 1, width: monitorWidth }),
            primaryMonitor: { index: 0, width: 640 },
        },
        actor: ACTOR,
        global: {
            ui_scale: 1,
            workspace_manager: {
                get_active_workspace: () => ({
                    get_work_area_for_monitor: index => {
                        Harness.equal(index, 1, "the applet's own monitor is measured");
                        return { x: 0, y: 0, width: workAreaWidth, height: 1000 };
                    },
                }),
            },
        },
    };
}

cases["the installed shell's work area comes from the active workspace"] = function () {
    /*
     * The layout-manager method this asked for is GNOME Shell's, so on
     * Cinnamon the width was always the whole monitor: a vertical panel that
     * left room for two columns was measured as room for three.
     */
    for (let [monitor, area] of [[1920, 1856], [2560, 1280], [1366, 1300]])
        Harness.equal(ShellMetrics.menuConstraints(installedShell(monitor, area)).availableWidth,
                      area, "a " + monitor + "px monitor with a " + area + "px work area");
};

cases["a workspace that will not answer falls back to the monitor width"] = function () {
    let shell = installedShell(1920, 0);
    Harness.equal(ShellMetrics.menuConstraints(shell).availableWidth, 1920,
                  "an empty work area is not a width");
    shell.global.workspace_manager.get_active_workspace = () => { throw new Error("no workspace"); };
    Harness.equal(ShellMetrics.menuConstraints(shell).availableWidth, 1920,
                  "and neither is a workspace manager that throws");
    delete shell.global.workspace_manager;
    Harness.equal(ShellMetrics.menuConstraints(shell).availableWidth, 1920,
                  "or a shell with none");
};
