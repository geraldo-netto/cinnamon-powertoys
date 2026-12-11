/*
 * The narrow boundary between the applet and Cinnamon's panel implementation.
 *
 * Labels, tooltips and named icons have public applet methods. Cinnamon does
 * not expose the tooltip lifecycle or a way to put a Gio.Icon on an applet,
 * though, so those two capabilities are detected here and nowhere else. A
 * shell version that changes either private object keeps the public fallback,
 * and everything installed here is put back when the applet is removed.
 */

/*
 * The theme's power artwork is a wide, short gauge: in the panel's 32-pixel
 * icon box it covers about 26 by 17 pixels, which reads as a smaller icon than
 * the square glyphs beside it even though the box is the same size every stock
 * applet uses. Scaling the box a notch gives that artwork more height without
 * touching the panel's own height, which is the user's setting.
 */
const PANEL_ICON_SIZE = 36;

const Log = require("./lib/log.js");

function _leftAlignedStyle(style) {
    let original = typeof style === "string" ? style : "";
    if (original.trim() === "")
        return "text-align: left;";
    return original + (/;\s*$/.test(original) ? " " : "; ") + "text-align: left;";
}

const PanelAdapter = class PanelAdapter {
    constructor(applet, callbacks) {
        callbacks = callbacks || {};
        this._applet = applet;
        this._beforeTooltip = callbacks.beforeTooltip || function () {};
        this._onTooltip = callbacks.onTooltip || function () {};
        this._tooltipVisible = false;
        this._destroyed = false;

        this._tooltip = null;
        this._originalShow = null;
        this._originalHide = null;
        this._wrappedShow = null;
        this._wrappedHide = null;
        this._tooltipActor = null;
        this._originalTooltipStyle = null;
        this._changedTooltipStyle = false;

        this._hoverActor = null;
        this._hoverSignals = [];
        this._hasTooltipLifecycle = this._installPrivateTooltip();
        if (!this._hasTooltipLifecycle)
            this._hasTooltipLifecycle = this._installHoverFallback();
    }

    _installPrivateTooltip() {
        let tooltip = this._applet?._applet_tooltip;
        if (!tooltip)
            return false;

        if (typeof tooltip.show !== "function" || typeof tooltip.hide !== "function")
            return false;

        let originalShow = tooltip.show;
        let originalHide = tooltip.hide;
        this._wrappedShow = function () {
            this._beforeTooltip();
            let result = originalShow.apply(tooltip, arguments);
            this._publishTooltip(this._visibleAfter(true));
            return result;
        }.bind(this);
        this._wrappedHide = function () {
            let result = originalHide.apply(tooltip, arguments);
            this._publishTooltip(this._visibleAfter(false));
            return result;
        }.bind(this);
        if (!this._replaceTooltipHooks(tooltip, originalShow, originalHide))
            return false;

        this._tooltip = tooltip;
        this._originalShow = originalShow;
        this._originalHide = originalHide;
        this._stylePrivateTooltip(tooltip);
        return true;
    }

    _replaceTooltipHooks(tooltip, originalShow, originalHide) {
        /* Some shell revisions expose these members without allowing them to
         * be replaced. Publish no partial integration if either assignment is
         * unusable. In particular, the actor has not been touched yet. */
        try {
            tooltip.show = this._wrappedShow;
            tooltip.hide = this._wrappedHide;
            if (tooltip.show !== this._wrappedShow || tooltip.hide !== this._wrappedHide)
                throw new Error("tooltip lifecycle hooks are not writable");
        } catch (error) {
            try { tooltip.show = originalShow; } catch (error_) {}
            try { tooltip.hide = originalHide; } catch (error_) {}
            return false;
        }
        return true;
    }

    _stylePrivateTooltip(tooltip) {
        /* Alignment is optional decoration on a now-working integration.
         * Preserve every declaration Cinnamon or the theme already supplied,
         * append our override, and retain the exact original for teardown. */
        let actor = tooltip._tooltip;
        if (actor && typeof actor.get_style === "function" &&
                typeof actor.set_style === "function") {
            let originalStyle;
            let styleRead = false;
            try {
                originalStyle = actor.get_style();
                styleRead = true;
                actor.set_style(_leftAlignedStyle(originalStyle));
                this._originalTooltipStyle = originalStyle;
                this._tooltipActor = actor;
                this._changedTooltipStyle = true;
            } catch (error) {
                /* Lifecycle hooks remain useful when styling is unavailable. */
                if (styleRead) {
                    try { actor.set_style(originalStyle); } catch (error_) {}
                }
            }
        }
    }

    /* Public actor events keep tooltip text current if private hooks disappear. */
    _installHoverFallback() {
        let actor = this._applet?.actor;
        if (!actor || typeof actor.connect !== "function" ||
            typeof actor.disconnect !== "function")
            return false;

        let signals = [];
        try {
            let enter = actor.connect("enter-event", () => {
                this._beforeTooltip();
                this._publishTooltip(true);
            });
            if (!enter)
                throw new Error("enter-event did not return a signal id");
            signals.push(enter);
            let leave = actor.connect("leave-event", () => {
                this._publishTooltip(false);
            });
            if (!leave)
                throw new Error("leave-event did not return a signal id");
            signals.push(leave);
        } catch (error) {
            for (let id of signals) {
                try { actor.disconnect(id); } catch (error_) {}
            }
            return false;
        }
        this._hoverActor = actor;
        this._hoverSignals = signals;
        return true;
    }

    _visibleAfter(fallback) {
        return this._tooltip && typeof this._tooltip.visible === "boolean"
            ? this._tooltip.visible : fallback;
    }

    _publishTooltip(visible) {
        visible = !!visible;
        if (visible === this._tooltipVisible)
            return;
        this._tooltipVisible = visible;
        this._onTooltip(visible);
    }

    get tooltipVisible() {
        return this._tooltipVisible;
    }

    get hasTooltipLifecycle() {
        return this._hasTooltipLifecycle;
    }

    setLabel(text) {
        if (this._applet && typeof this._applet.set_applet_label === "function")
            this._applet.set_applet_label(text);
    }

    setTooltip(text) {
        if (this._applet && typeof this._applet.set_applet_tooltip === "function")
            this._applet.set_applet_tooltip(text);
    }

    setSymbolicIcon(name) {
        if (this._applet && typeof this._applet.set_applet_icon_symbolic_name === "function")
            this._applet.set_applet_icon_symbolic_name(name);
        this.applyIconSize();
    }

    setIconPath(path) {
        if (this._applet && typeof this._applet.set_applet_icon_path === "function")
            this._applet.set_applet_icon_path(path);
        this.applyIconSize();
    }

    /*
     * Setting an icon replaces the actor's size, so this runs after every one
     * of the three ways this applet sets one rather than once at startup.
     * Both paths are used deliberately: the property is what St reads, and an
     * inline style is the one declaration the desktop theme's own
     * `.applet-icon` rule cannot outrank.
     */
    applyIconSize(size) {
        let wanted = Number.isFinite(size) && size > 0 ? Math.floor(size) : PANEL_ICON_SIZE;
        let actor = this._applet?._applet_icon;
        if (!actor || typeof actor.set_icon_size !== "function")
            return false;
        actor.set_icon_size(wanted);
        if (typeof actor.set_style === "function")
            actor.set_style("icon-size: " + wanted + "px;");
        return true;
    }

    /* A named icon is the public fallback when the private icon actor moved.
     * UPower already supplied the exact battery state as an icon name; the
     * public symbolic setter wants that name without the suffix it adds. */
    setBatteryIcon(fallbackName, icon, sourceName) {
        let named = typeof sourceName === "string" &&
                    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sourceName)
            ? sourceName.replace(/-symbolic$/, "") : "";
        this.setSymbolicIcon(named || fallbackName);
        let actor = this._applet?._applet_icon;
        if (!actor || !icon)
            return false;
        try {
            actor.gicon = icon;
            this.applyIconSize();
            return true;
        } catch (e) {
            return false;
        }
    }

    _restoreTooltipHooks() {
        if (!this._tooltip)
            return;
        try {
            if (this._tooltip.show === this._wrappedShow)
                this._tooltip.show = this._originalShow;
        } catch (e) {
            /* Cinnamon may freeze a private member before teardown. */
        }
        try {
            if (this._tooltip.hide === this._wrappedHide)
                this._tooltip.hide = this._originalHide;
        } catch (e) {
            /* Restore every independent hook best-effort. */
        }
    }

    _restoreTooltipStyle() {
        if (!this._changedTooltipStyle || !this._tooltipActor ||
            typeof this._tooltipActor.set_style !== "function")
            return;
        try {
            this._tooltipActor.set_style(this._originalTooltipStyle);
        } catch (e) {
            /* The actor may already be final. */
        }
    }

    /* Idempotent, the way _restoreTooltipHooks is: letting the actor go is
     * half of disconnecting from it. Keeping the reference meant the adapter
     * outlived the applet still holding the panel actor Cinnamon was tearing
     * down, and a second call walked an emptied list against a dead actor. */
    _disconnectHover() {
        if (!this._hoverActor)
            return;
        for (let id of this._hoverSignals) {
            try {
                this._hoverActor.disconnect(id);
            } catch (e) {
                /* The actor may already have been destroyed by Cinnamon. */
            }
        }
        this._hoverSignals = [];
        this._hoverActor = null;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        this._restoreTooltipHooks();
        this._restoreTooltipStyle();
        this._disconnectHover();
        this._publishTooltip(false);
        this._beforeTooltip = function () {};
        this._onTooltip = function () {};
        this._applet = null;
    }
};

/*
 * The applet's handlers on shell objects, each held from the moment it is
 * connected.
 *
 * The applet used to connect two actor signals in one expression and store
 * both handles once both had succeeded, so a second registration that threw
 * left the first callback connected with nothing naming it, and the rollback
 * after a failed construction could not reach it. Here a handle is recorded
 * as soon as connect() returns it, and release() lets go of every one that was
 * - a refusal logged, the rest still disconnected.
 */
const ShellSignals = class ShellSignals {
    constructor() {
        this._held = [];
    }

    connect(object, name, handler) {
        let id = object.connect(name, handler);
        this._held.push({ object: object, name: name, id: id });
        return id;
    }

    release() {
        let held = this._held.splice(0).reverse();
        for (let signal of held)
            Log.release("the " + signal.name + " signal",
                        () => signal.object.disconnect(signal.id));
    }
};

/*
 * What Cinnamon's base Applet constructor acquired, for an applet that will
 * never reach the panel.
 *
 * The shell removes a placed applet through _onAppletRemovedFromPanel, which
 * disconnects the base's handler on the global panel-edit-mode setting before
 * calling on_applet_removed_from_panel. A constructor that throws after the
 * base initialization never returns an applet to remove, so that handler
 * stayed connected for the session, holding the dead applet, and the context
 * menu the base put in the UI group stayed there. This is that removal for the
 * unplaced case: the handler, the context menu, and the actor - which takes
 * the tooltip and the drag handle with it. Each release is contained and
 * forgotten, so a second call does nothing.
 */
function releaseUnplacedApplet(applet, settings) {
    let editModeId = applet._panelEditModeChangedId;
    applet._panelEditModeChangedId = 0;
    if (editModeId)
        Log.release("the panel-edit-mode signal", () => settings.disconnect(editModeId));

    let contextMenu = applet._applet_context_menu;
    applet._applet_context_menu = null;
    if (contextMenu) {
        Log.release("the context menu registration",
                    () => applet._menuManager.removeMenu(contextMenu));
        Log.release("the context menu", () => contextMenu.destroy());
    }

    let actor = applet.actor;
    applet.actor = null;
    if (actor)
        Log.release("the applet actor", () => actor.destroy());
}
