/* Cinnamon's private panel objects stay behind one tested compatibility edge. */

const Harness = imports.harness;
const CinnamonPanel = Harness.requireXlet("./lib/cinnamon-panel.js");
const Log = Harness.requireXlet("./lib/log.js");

var cases = {};

function publicApplet(calls, actor) {
    return {
        actor: actor,
        set_applet_label: text => calls.push(["label", text]),
        set_applet_tooltip: text => calls.push(["tooltip", text]),
        set_applet_icon_symbolic_name: name => calls.push(["symbolic", name]),
        set_applet_icon_path: path => calls.push(["path", path]),
    };
}

cases["every way of setting the panel icon also sets its size"] = function () {
    /*
     * The theme's power artwork is wide and short: in a 32-pixel box it covers
     * about 26 by 17 and reads as a smaller icon than the square glyphs beside
     * it. Setting an icon replaces the actor's size, so a size applied once at
     * startup is lost on the first battery change; and the property alone is
     * outranked by the theme's own `.applet-icon` rule, which is what the
     * inline style is for.
     */
    let calls = [];
    let sizes = [];
    let styles = [];
    let iconActor = {
        gicon: null,
        set_icon_size: size => sizes.push(size),
        set_style: value => styles.push(value),
    };
    let applet = publicApplet(calls, null);
    applet._applet_icon = iconActor;
    let panel = new CinnamonPanel.PanelAdapter(applet, {});

    panel.setSymbolicIcon("powertoys");
    panel.setIconPath("/icons/balanced.svg");
    Harness.ok(panel.setBatteryIcon("battery-full", {}, "battery-good-symbolic"),
               "Gio.Icon actor available");

    Harness.deepEqual(sizes, [36, 36, 36, 36], "each icon set carries the size with it");
    Harness.deepEqual(styles, [
        "icon-size: 36px;", "icon-size: 36px;", "icon-size: 36px;", "icon-size: 36px;",
    ], "the theme rule is outranked by an inline declaration");
    Harness.ok(panel.applyIconSize(28), "an explicit size is honoured");
    Harness.equal(sizes[sizes.length - 1], 28, "explicit size applied");
    Harness.ok(!panel.applyIconSize.call({_applet: {}}, 32),
               "no private icon actor invented");

    panel.destroy();
};

cases["private tooltip hooks report reality and are restored"] = function () {
    let style = "color: red; padding: 4px;";
    let tooltipActor = {
        get_style: () => style,
        set_style: value => { style = value; },
    };
    let tooltip = {
        visible: false,
        _tooltip: tooltipActor,
        show: function (answer) {
            this.visible = answer !== "declined";
            return answer;
        },
        hide: function (answer) {
            this.visible = false;
            return answer;
        },
    };
    let originalShow = tooltip.show;
    let originalHide = tooltip.hide;
    let calls = [];
    let lifecycle = [];
    let before = 0;
    let iconActor = { gicon: null };
    let applet = publicApplet(calls, null);
    applet._applet_tooltip = tooltip;
    applet._applet_icon = iconActor;

    let panel = new CinnamonPanel.PanelAdapter(applet, {
        beforeTooltip: () => { before++; },
        onTooltip: visible => lifecycle.push(visible),
    });
    Harness.equal(style, "color: red; padding: 4px; text-align: left;",
                  "multiline alignment preserves Cinnamon's inline declarations");
    Harness.ok(panel.hasTooltipLifecycle, "private lifecycle detected");

    Harness.equal(tooltip.show("declined"), "declined", "show return value preserved");
    Harness.equal(before, 1, "text prepared before a declined show");
    Harness.deepEqual(lifecycle, [], "declined show not reported as visible");
    Harness.equal(tooltip.show("shown"), "shown", "show arguments preserved");
    Harness.ok(panel.tooltipVisible, "visible state read from Cinnamon");
    Harness.deepEqual(lifecycle, [true], "visible tooltip announced once");
    Harness.equal(tooltip.hide("hidden"), "hidden", "hide return value preserved");
    Harness.deepEqual(lifecycle, [true, false], "hidden tooltip announced");

    panel.setLabel("61%");
    panel.setTooltip("Consumption: 12 W");
    panel.setSymbolicIcon("powertoys");
    panel.setIconPath("/icons/balanced.svg");
    let gicon = {};
    Harness.ok(panel.setBatteryIcon("battery-full", gicon, "battery-good-symbolic"),
               "Gio.Icon actor available");
    Harness.equal(iconActor.gicon, gicon, "Gio.Icon applied");
    Harness.deepEqual(calls, [
        ["label", "61%"],
        ["tooltip", "Consumption: 12 W"],
        ["symbolic", "powertoys"],
        ["path", "/icons/balanced.svg"],
        ["symbolic", "battery-good"],
    ], "public applet methods used");

    tooltip.show("shown");
    panel.destroy();
    Harness.equal(tooltip.show, originalShow, "show restored");
    Harness.equal(tooltip.hide, originalHide, "hide restored");
    Harness.equal(style, "color: red; padding: 4px;", "theme style restored exactly");
    Harness.deepEqual(lifecycle, [true, false, true, false],
                      "active tooltip closed for its consumer");
    panel.destroy();
};

cases["incomplete private tooltip hooks do not mutate the actor"] = function () {
    let style = "padding: 6px;";
    let styleWrites = 0;
    let tooltip = {
        _tooltip: {
            get_style: () => style,
            set_style: value => { style = value; styleWrites++; },
        },
        show: function () {},
        /* no private hide hook: this integration is not usable */
    };
    let nextId = 0;
    let actor = {
        connect: () => ++nextId,
        disconnect: () => {},
    };
    let applet = publicApplet([], actor);
    applet._applet_tooltip = tooltip;

    let panel = new CinnamonPanel.PanelAdapter(applet);
    Harness.ok(panel.hasTooltipLifecycle, "the public hover fallback remains available");
    Harness.equal(styleWrites, 0, "validation happens before any private actor mutation");
    Harness.equal(style, "padding: 6px;", "the existing inline style is untouched");
    panel.destroy();
};

cases["unwritable private tooltip hooks roll back before fallback"] = function () {
    let originalShow = function () {};
    let originalHide = function () {};
    let tooltip = { show: originalShow };
    Object.defineProperty(tooltip, "hide", {
        configurable: false,
        enumerable: true,
        value: originalHide,
        writable: false,
    });
    let nextId = 0;
    let actor = {
        connect: () => ++nextId,
        disconnect: () => {},
    };
    let applet = publicApplet([], actor);
    applet._applet_tooltip = tooltip;

    let panel = new CinnamonPanel.PanelAdapter(applet);
    Harness.ok(panel.hasTooltipLifecycle, "the public fallback replaces unusable hooks");
    Harness.equal(tooltip.show, originalShow, "a partial show replacement is rolled back");
    Harness.equal(tooltip.hide, originalHide, "the private hide hook remains untouched");
    panel.destroy();
};

cases["a tooltip style failure restores the original without losing lifecycle"] = function () {
    let style = "padding: 3px;";
    let writes = 0;
    let tooltip = {
        visible: false,
        _tooltip: {
            get_style: () => style,
            set_style: value => {
                style = value;
                writes++;
                if (writes === 1)
                    throw new Error("theme rejected alignment");
            },
        },
        show: function () { this.visible = true; },
        hide: function () { this.visible = false; },
    };
    let applet = publicApplet([], null);
    applet._applet_tooltip = tooltip;

    let panel = new CinnamonPanel.PanelAdapter(applet);
    Harness.ok(panel.hasTooltipLifecycle, "styling is optional to the valid lifecycle hooks");
    Harness.equal(style, "padding: 3px;", "the failed mutation restores the exact style");
    Harness.equal(writes, 2, "one attempted mutation and one recovery write");
    panel.destroy();
    Harness.equal(writes, 2, "teardown does not restore an unapplied style a second time");
};

cases["public hover events are the fallback and disconnect cleanly"] = function () {
    let nextId = 0;
    let handlers = {};
    let disconnected = [];
    let actor = {
        connect: function (signal, callback) {
            let id = ++nextId;
            handlers[signal] = { id: id, callback: callback };
            return id;
        },
        disconnect: id => disconnected.push(id),
    };
    let calls = [];
    let lifecycle = [];
    let before = 0;
    let panel = new CinnamonPanel.PanelAdapter(publicApplet(calls, actor), {
        beforeTooltip: () => { before++; },
        onTooltip: visible => lifecycle.push(visible),
    });

    Harness.ok(panel.hasTooltipLifecycle, "hover fallback installed");
    handlers["enter-event"].callback();
    Harness.equal(before, 1, "tooltip prepared on entry");
    Harness.ok(panel.tooltipVisible, "entry treated as visible fallback");
    handlers["leave-event"].callback();
    Harness.deepEqual(lifecycle, [true, false], "hover lifecycle announced");

    Harness.ok(!panel.setBatteryIcon("battery-full", {}, "battery-caution-symbolic"),
               "no private icon actor");
    Harness.deepEqual(calls, [["symbolic", "battery-caution"]],
                      "the current UPower state remains available publicly");
    panel.destroy();
    Harness.deepEqual(disconnected.sort(), [1, 2], "both hover hooks disconnected");

    /* Teardown lets the panel actor go with the handlers: the adapter can
     * outlive the applet, and holding a live reference to an actor Cinnamon
     * is destroying is what a repeated disconnect used to walk into. */
    panel._disconnectHover();
    Harness.deepEqual(disconnected.sort(), [1, 2], "disconnecting again touches nothing");
    panel.destroy();
    Harness.deepEqual(disconnected.sort(), [1, 2], "and neither does a second teardown");
};

cases["partial hover fallback wiring is rolled back"] = function () {
    for (let second of [0, "throw"]) {
        let disconnected = [];
        let calls = 0;
        let actor = {
            connect: function () {
                calls++;
                if (calls === 1)
                    return 41;
                if (second === "throw")
                    throw new Error("leave-event unavailable");
                return second;
            },
            disconnect: id => disconnected.push(id),
        };
        let panel = new CinnamonPanel.PanelAdapter(publicApplet([], actor));
        Harness.ok(!panel.hasTooltipLifecycle, "partial wiring is not published");
        Harness.deepEqual(disconnected, [41], "the first signal is released immediately");
        panel.destroy();
        Harness.deepEqual(disconnected, [41], "teardown does not own rolled-back wiring");
    }
};

cases["tooltip teardown continues after a private restoration failure"] = function () {
    let originalShow = function () {};
    let originalHide = function () {};
    let show = originalShow;
    let showWrites = 0;
    let style = "padding: 2px;";
    let tooltip = {
        visible: false,
        hide: originalHide,
        _tooltip: {
            get_style: () => style,
            set_style: value => { style = value; },
        },
    };
    Object.defineProperty(tooltip, "show", {
        configurable: true,
        get: () => show,
        set: value => {
            showWrites++;
            if (showWrites > 1)
                throw new Error("show became read-only");
            show = value;
        },
    });
    let applet = publicApplet([], null);
    applet._applet_tooltip = tooltip;
    let panel = new CinnamonPanel.PanelAdapter(applet);

    panel.destroy();
    Harness.equal(tooltip.hide, originalHide, "the independent hide hook is restored");
    Harness.equal(style, "padding: 2px;", "tooltip styling is still restored");
};

cases["missing shell capabilities degrade without throwing"] = function () {
    let panel = new CinnamonPanel.PanelAdapter({});
    Harness.ok(!panel.hasTooltipLifecycle, "no lifecycle invented");
    panel.setLabel("text");
    panel.setTooltip("text");
    panel.setSymbolicIcon("icon");
    panel.setIconPath("/icon.svg");
    Harness.ok(!panel.setBatteryIcon("battery", {}), "no private icon actor invented");
    panel.setBatteryIcon("battery-full", {}, "/not/an/icon");
    panel.destroy();
};

/* Something to connect to, which numbers its handlers and can be told to
 * refuse a given signal. */
function emitter(name, refuse) {
    let state = { name: name, connected: [], disconnected: [] };
    state.connect = (signal, handler) => {
        if (signal === refuse)
            throw new Error(name + " will not take " + signal);
        state.connected.push(signal);
        return state.connected.length;
    };
    state.disconnect = id => state.disconnected.push(id);
    return state;
}

cases["a shell signal is disconnectable from the moment it is connected"] = function () {
    /*
     * The applet stored its actor handles only after every connection had
     * succeeded, so a later registration that threw stranded the earlier
     * callbacks: the rollback had nothing naming them to disconnect.
     */
    let actor = emitter("actor");
    let theme = emitter("theme", "changed");
    let signals = new CinnamonPanel.ShellSignals();
    signals.connect(actor, "scroll-event", () => {});
    Harness.throws(() => signals.connect(theme, "changed", () => {}),
                   "the failing registration is not hidden");
    signals.release();
    Harness.deepEqual(actor.disconnected, [1], "the handler connected before it is let go of");
    Harness.deepEqual(theme.disconnected, [], "and nothing is disconnected that never connected");
    signals.release();
    Harness.deepEqual(actor.disconnected, [1], "a second release disconnects nothing twice");
};

cases["one refused disconnection does not keep the rest connected"] = function () {
    let first = emitter("first");
    let second = emitter("second");
    second.disconnect = () => { throw new Error("already gone"); };
    let third = emitter("third");
    let signals = new CinnamonPanel.ShellSignals();
    signals.connect(first, "a", () => {});
    signals.connect(second, "b", () => {});
    signals.connect(third, "c", () => {});
    let lines = [];
    Log.setSink(line => lines.push(line));
    try {
        signals.release();
    } finally {
        Log.setSink(null);
    }
    Harness.deepEqual([first.disconnected, third.disconnected], [[1], [1]],
                      "both neighbours of the refusal are released");
    Harness.equal(lines.length, 1, "and the refusal is logged");
};

cases["the middle click reaches the applet through the shell's own hook"] = function () {
    /*
     * Cinnamon connects the applet actor's button-press-event before any
     * subclass code runs, calls on_applet_middle_clicked from it and consumes
     * the event in normal panel mode, so a second handler the applet
     * connected never saw a middle click there - and did see one in edit
     * mode, where the shell deliberately acts on nothing.
     */
    let source = Harness.shellSource();
    Harness.ok(source.indexOf('"button-press-event"') < 0,
               "the applet connects no button-press handler of its own");
    Harness.ok(/\n    on_applet_middle_clicked\(event\) \{\n[^}]*this\._input\.onButtonPress\(this\.actor, event\)/
                   .test(source),
               "the configured action is routed from the shell's hook");
    Harness.ok(source.indexOf("this._shellSignals.connect(this.actor, \"scroll-event\"") >= 0,
               "the remaining actor signal is held from the moment it is connected");

    let installed = "/usr/share/cinnamon/js/ui/applet.js";
    if (!imports.gi.GLib.file_test(installed, imports.gi.GLib.FileTest.EXISTS))
        Harness.skip("no installed Cinnamon to read the dispatch order from");
    let shell = Harness.readFile(installed);
    let handler = shell.slice(shell.indexOf("_onButtonPressEvent (actor, event) {"));
    handler = handler.slice(0, handler.indexOf("\n    }\n"));
    let disabled = handler.indexOf("if (!this._applet_enabled)");
    let editMode = handler.indexOf("if (!this._draggable.inhibit)");
    let middle = handler.indexOf("this.on_applet_middle_clicked(event)");
    Harness.ok(disabled >= 0 && editMode > disabled && middle > editMode,
               "the installed shell turns away disabled applets and edit mode " +
               "before it calls the middle-click hook");
    Harness.ok(shell.indexOf("this.actor.connect('button-press-event', " +
                             "Lang.bind(this, this._onButtonPressEvent))") >= 0,
               "and connects that handler in the base constructor, ahead of the applet");
};

/* What Cinnamon's base Applet._init leaves on an applet, recording what is
 * done to each part. */
function baseApplet(calls, refuse) {
    let part = name => () => {
        calls.push(name);
        if (name === refuse)
            throw new Error(name + " refused");
    };
    let contextMenu = { destroy: part("context menu destroyed") };
    return {
        _panelEditModeChangedId: 41,
        _applet_context_menu: contextMenu,
        _menuManager: {
            removeMenu: menu => {
                Harness.equal(menu, contextMenu, "the context menu is the one unregistered");
                part("context menu unregistered")();
            },
        },
        actor: { destroy: part("actor destroyed") },
    };
}

cases["an applet that never reached the panel lets go of what its base acquired"] = function () {
    /*
     * A constructor that throws after Cinnamon's base initialization never
     * returns an applet for the shell to remove, so the base's own removal -
     * the global panel-edit-mode handler, the context menu in the UI group,
     * the actor and the tooltip that dies with it - never ran.
     */
    let calls = [];
    let settings = { disconnect: id => calls.push("panel-edit-mode " + id + " disconnected") };
    let applet = baseApplet(calls);
    CinnamonPanel.releaseUnplacedApplet(applet, settings);
    Harness.deepEqual(calls, [
        "panel-edit-mode 41 disconnected",
        "context menu unregistered",
        "context menu destroyed",
        "actor destroyed",
    ], "each base resource is released exactly once");

    calls.length = 0;
    applet.actor = null;
    CinnamonPanel.releaseUnplacedApplet(applet, settings);
    Harness.deepEqual(calls, [], "and a second call releases nothing again");
};

cases["one base release that throws does not strand the others"] = function () {
    let calls = [];
    let settings = { disconnect: () => { throw new Error("no such handler"); } };
    let applet = baseApplet(calls, "context menu unregistered");
    let lines = [];
    Log.setSink(line => lines.push(line));
    try {
        CinnamonPanel.releaseUnplacedApplet(applet, settings);
    } finally {
        Log.setSink(null);
    }
    Harness.deepEqual(calls, ["context menu unregistered", "context menu destroyed",
                              "actor destroyed"],
                      "the menu and the actor are still released");
    Harness.equal(lines.length, 2, "and both refusals are logged");
};

cases["a failed construction releases the applet's resources and then the base's"] = function () {
    let source = Harness.shellSource();
    let start = source.indexOf("constructor(metadata, orientation");
    let constructor = source.slice(start, source.indexOf("\n    _initialize(metadata", start));
    let teardown = constructor.indexOf("this._teardown();");
    let base = constructor.indexOf("CinnamonPanel.releaseUnplacedApplet(this, global.settings);");
    Harness.ok(teardown >= 0 && base > teardown,
               "the subclass teardown runs first, then the base release, before the rethrow");
    Harness.ok(constructor.indexOf("throw error;") > base, "and the failure is still reported");
};
