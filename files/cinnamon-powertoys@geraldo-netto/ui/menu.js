/*
 * cinnamon-powertoys - the menu.
 *
 * Everything inside the popup: the columns it is laid out in, the sections
 * that stop those columns aligning with each other, and the presenter that
 * builds every group once and then does nothing but hand each update to the
 * rows and controls that are already there.
 *
 * It reads no backend and calls none. What the user does arrives as the
 * callbacks it was constructed with, and what to show arrives as one reading
 * and one set of options per update.
 *
 * Cinnamon widgets, so see the note in ui/rows.js about why this is not a
 * library.
 */

const PopupMenu = imports.ui.popupMenu;

const Format = require("./lib/format.js");
const KeyedList = require("./lib/keyed-list.js");
const MenuLayout = require("./lib/menu-layout.js");
const ProfileView = require("./lib/profile-view.js");
const Reading = require("./lib/reading.js");
const Translate = require("./lib/gettext.js");
const Controls = require("./ui/controls.js");
const Groups = require("./ui/groups.js");
const Rows = require("./ui/rows.js");

const _ = Translate._;
const ngettext = Translate.ngettext;

const BacklightSlider = Controls.BacklightSlider;
const ChoiceControl = Controls.ChoiceControl;
const SegmentedControl = Controls.SegmentedControl;
const InfoRow = Rows.InfoRow;
const NoteRow = Rows.NoteRow;


/*
 * A section whose columns line up with itself and with nothing else.
 *
 * Everything in a popup menu is laid out in columns, and Cinnamon aligns them
 * across the whole menu: before it measures, the menu asks every item how wide
 * its columns want to be, takes the widest of each, and hands that back down to
 * all of them. In one column of rows that is what makes labels and values line
 * up; with the columns side by side it made each of them as wide as the widest
 * row anywhere in the menu, so one long scaling driver name in the left column
 * set the width of both and the menu came out over a thousand pixels across.
 * The brightness sliders are in one of these for the same reason, so that a
 * monitor's name does not have to line up with a sensor's.
 *
 * Breaking the chain at the boundary is two lines: tell the menu nothing, and
 * ignore what it says in favour of what this section's own rows need. Rows
 * inside a column still align with each other, including the ones in the
 * nested sections the lists live in, because those are untouched.
 */
class PanelSection extends PopupMenu.PopupMenuSection {
    getColumnWidths() {
        return [];
    }

    setColumnWidths() {
        super.setColumnWidths(super.getColumnWidths());
    }
}

/* A style class that follows a condition rather than being added once. */
function _setClass(actor, name, wanted) {
    if (wanted)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

/*
 * One column of the menu.
 *
 * A PopupMenuSection's actor is its own box, so a section is a container the
 * rest of the menu machinery already understands - items added to it are laid
 * out inside it rather than in the menu, and hiding its actor hides the whole
 * column.
 *
 * A column used to carry a title of its own with a summary beside it:
 * "Performance   Balanced", "Sensors   80.8 °C". Those read well until the
 * rows under them were open all the time, at which point every title was
 * repeating the first row beneath it and the temperature was on screen four
 * times over. What is left is a plain container; the headings inside it name
 * the groups, and the numbers are stated once each.
 */
class Column {
    constructor(parent, shelf) {
        this._section = new PanelSection();
        this._section.actor.add_style_class_name("powertoys-panel");
        parent.addMenuItem(this._section);

        /* Which shelf this column is on, which is fixed. What moves is
         * whether the shelves and the boxes holding them are laid out across
         * or down; see lib/menu-layout.js. */
        this.shelf = shelf || 0;
        this.menu = this._section;
        this.actor = this._section.actor;
    }

    /*
     * A heading plus the section its rows go in, hidden and shown together.
     *
     * `spaced` sets a wider gap above the heading, for a group that follows
     * one it has nothing to do with. The profile and the processor sit close
     * together because the first writes the second; the brightness under them
     * answers to neither, and at the same gap it read as one more thing the
     * power profile does.
     */
    group(title, options) {
        let heading = Rows.headingItem(title);
        if (options?.spaced)
            heading.actor.add_style_class_name("powertoys-group-spaced");
        this._section.addMenuItem(heading);
        let section = new PopupMenu.PopupMenuSection();
        this._section.addMenuItem(section);
        return {
            heading: heading,
            menu: section,
            setVisible: visible => {
                heading.actor.visible = visible;
                section.actor.visible = visible;
            },
        };
    }
}

/*
 * The menu, from the summary line at the top to the settings entry at the
 * bottom.
 *
 * It owns its widgets and updates them from a reading plus the options that
 * say what to show. It reads no setting and touches no backend: what the user
 * clicks is reported through the actions it was handed, and everything it
 * displays arrives as an argument.
 *
 */
class MenuPresenter {
    constructor(menu, actions, backlights) {
        this._menu = menu;
        this._actions = actions;
        this._build(backlights || {});
    }

    /*
     * Three columns, with the settings rows below them.
     *
     * One subject each, left to right in the order they answer to each other:
     * what the machine has been told to do, what is plugged into it, and what
     * all of that is doing to the temperature. The profile and the processor
     * share the first because the profile is what sets the processor - they
     * are two levels of one decision, not two subjects.
     *
     * The sliders used to run the full width above all three, on the reasoning
     * that a slider reads as a track rather than as a column. What that cost
     * was a band of menu as wide as three columns holding one control and a
     * rule under it, above a first column that ended well short of the bottom
     * of the other two. They are in that column now, under the settings the
     * profile writes, which is where the space already was.
     *
     * A column is only there while something in it is, so a machine with no
     * profiles and no cpufreq, or a user who has switched the devices off,
     * gets two columns or one rather than a gap where a column would have
     * been. See _syncColumns.
     */
    _build(backlights) {
        /* A section laid out the other way round is a row of columns.
         *
         * Two shelves inside it, always in the same order and never emptied
         * into one another: the arrangement changes by turning boxes between
         * across and down, not by moving columns between them. Re-parenting
         * would take the keyboard order and the menu's own list of items with
         * it, and an applet that rearranges itself must not rearrange what
         * Tab does. See lib/menu-layout.js for the three shapes. */
        this._columns = new PopupMenu.PopupMenuSection();
        this._columns.actor.set_vertical(false);
        this._columns.actor.add_style_class_name("powertoys-columns");
        this._menu.addMenuItem(this._columns);

        this._shelves = [new PopupMenu.PopupMenuSection(),
                         new PopupMenu.PopupMenuSection()];
        for (let shelf of this._shelves) {
            shelf.actor.set_vertical(false);
            shelf.actor.add_style_class_name("powertoys-shelf");
            this._columns.addMenuItem(shelf);
        }

        this._constraints = null;
        this._performanceColumn = new Column(this._shelves[0], 0);
        this._deviceColumn = new Column(this._shelves[0], 0);
        this._sensorColumn = new Column(this._shelves[1], 1);
        this._columnList = [this._performanceColumn, this._deviceColumn, this._sensorColumn];

        this._buildProfileGroup();
        this._buildCpuGroup();
        this._buildBrightness(backlights);
        /* Two groups that own their own build, sync and update; see
         * ui/groups.js. */
        this._devices = new Groups.DeviceGroup(this._deviceColumn, this._actions);
        this._sensors = new Groups.SensorGroup(this._sensorColumn);

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._menu.addSettingsAction(_("System power settings"), "power");
    }

    /*
     * The backlights, at the foot of the first column. Each slider hides
     * itself when there is no such backlight, and the heading goes with the
     * last of them.
     *
     * Under a heading of their own the built in ones are named for what they
     * light rather than for what the slider does: "Screen" and "Keyboard",
     * where they used to be "Brightness" and "Keyboard backlight" and had to
     * carry that word themselves. The monitors keep their own names, which is
     * the only thing telling one from another.
     *
     * The monitors are a list rather than three fixed rows: how many there are
     * is not known when the menu is built, because finding out means spawning
     * ddcutil and waiting for hardware that answers in tenths of a second. The
     * section they live in belongs to them alone, since it is emptied and
     * refilled whenever a monitor is plugged in or unplugged.
     */
    _buildBrightness(backlights) {
        this._backlightSliders = [];
        this._screenBacklightSlider = null;
        this._brightnessGroup = this._performanceColumn.group(_("Brightness"),
                                                              { spaced: true });
        this._brightness = this._brightnessGroup.menu;

        if (backlights.screen)
            this._screenBacklightSlider = this._addBacklight(
                _("Screen"), "display-brightness", backlights.screen);

        this._monitors = backlights.monitor || null;
        let monitorSection = new PopupMenu.PopupMenuSection();
        this._brightness.addMenuItem(monitorSection);
        this._monitorList = new KeyedList.KeyedList(
            monitorSection,
            entry => entry.note
                ? this._createNote(entry.label)
                : new BacklightSlider(entry.label, "display-brightness", entry.control),
            (row, entry) => {
                if (!entry.note) {
                    row.adopt(entry.label, entry.control);
                    row.sync();
                }
            });

        if (backlights.keyboard)
            this._addBacklight(_("Keyboard"), "keyboard-brightness", backlights.keyboard);
    }

    /*
     * Which power profile is in force: the one control in this menu that most
     * visits are for, so it is the first thing in the first column.
     */
    _buildProfileGroup() {
        this._profileGroup = this._performanceColumn.group(_("Power profile"));

        this._profileControl = new SegmentedControl(
            Format.profileLabel, value => this._actions.setProfile(value));
        this._profileGroup.menu.addMenuItem(this._profileControl);

        /* A backend with one profile reports useful status but no choice. The
         * same non-reactive value row used by one-value CPU settings keeps it
         * visible without putting a button or keyboard stop around it. */
        this._profileValueRow = new InfoRow(_("Profile"), "");
        this._profileValueRow.actor.hide();
        this._profileGroup.menu.addMenuItem(this._profileValueRow);

        this._degradedRow = new InfoRow(_("Performance limited"), "");
        this._degradedRow.setWarning(true);
        this._degradedRow.actor.hide();
        this._profileGroup.menu.addMenuItem(this._degradedRow);

        this._holdsRow = new InfoRow(_("Profile holds"), "");
        this._holdsRow.actor.hide();
        this._profileGroup.menu.addMenuItem(this._holdsRow);
    }

    /*
     * What the processor has been told to do. Only that.
     *
     * It used to open with the frequency, the temperature and the scaling
     * driver, which are three readings and not three settings. The
     * temperature was the same number as Tctl under the chip's own name in
     * the sensors, stated twice in one menu; the other two are readings about
     * that same chip and are filed with it now, under its name, where the
     * question "what is this processor doing" is already answered. What is
     * left here is the three things that can be changed.
     *
     * The governor and the energy preference were behind an *Advanced*
     * disclosure, on the reasoning that they are what a profile sets and are
     * rarely worth changing by hand. What that produced was a menu which hid
     * two of the processor's own settings behind a click and gave no hint of
     * what was under it - and a disclosure is a promise that what is inside is
     * different in kind, which these are not. They are two more processor
     * settings. They are shown.
     */
    _buildCpuGroup() {
        this._cpuGroup = this._performanceColumn.group(_("Processor"));
        let menu = this._cpuGroup.menu;

        /* The switch carries its own read-only mode: insensitive still shows
         * the state. What it cannot show is a state nobody could read, so that
         * is a reading row instead; see Reading.boostView. */
        this._boostSwitch = new PopupMenu.PopupSwitchMenuItem(_("Turbo boost"), false);
        this._boostSwitch.connect("toggled", (item, state) => this._actions.setBoost(state));
        menu.addMenuItem(this._boostSwitch);
        this._boostUnknownRow = new InfoRow(_("Turbo boost"), _("Unknown"));
        this._boostUnknownRow.actor.hide();
        menu.addMenuItem(this._boostUnknownRow);

        /*
         * The governor and the energy preference, where they are anybody's to
         * set. Under power-profiles-daemon they are not: the daemon writes
         * both from whichever profile is in force and writes them again on the
         * next profile change or mains transition, so the power profile above
         * is the control and these go entirely. They were stated under the
         * processor's name in the sensors for a while, as readings; see
         * _cpuReadingRows for why that came back out.
         *
         * They stay controls where nothing else is writing them: a machine
         * with no profiles at all, or one whose only profile is the ACPI
         * platform profile, which writes firmware and never goes near cpufreq.
         * There the governor is the only way to ask for speed.
         */
        this._governorControl = new ChoiceControl(menu, _("Governor"),
                                                  Format.governorLabel,
                                                  value => this._actions.setGovernor(value));
        this._energyControl = new ChoiceControl(menu, _("Energy preference"),
                                                Format.energyPreferenceLabel,
                                                value => this._actions.setEnergyPreference(value));
    }

    /*
     * Anything with a charge in it, and the one setting that governs how full
     * a battery is allowed to get.
     *
     * Called "Devices" rather than "Batteries and devices" because the second
     * half of that title always covered the first: everything listed here is a
     * device, and on a desktop where the only entry is a headset a heading
     * promising batteries is promising something that is not there.
     */
    /*
     * The sliders alone, without touching anything else.
     *
     * A backlight changing says nothing about batteries, sensors or the
     * processor, and the control already knows its own new value, so there is
     * nothing to go and read.
     */
    syncBacklights(externalDisplayMode) {
        for (let slider of this._backlightSliders)
            slider.sync();
        /* A closed laptop panel still has a working kernel backlight, but it
         * is not a screen the user can see. Its row gives way to the external
         * monitor rows until the lid opens again. */
        if (this._screenBacklightSlider && externalDisplayMode)
            this._screenBacklightSlider.actor.hide();
        this._syncMonitors();

        /* A heading over nothing on a machine with no backlight and no monitor
         * this applet can reach. */
        this._brightnessGroup.setVisible(
            this._backlightSliders.some(slider => slider.actor.visible) ||
            this._monitorList.items.length > 0);

        /*
         * And the column that group is in, which is only otherwise decided by
         * a whole update.
         *
         * A monitor answering the probe while the menu is open shows the group
         * here, but where the profile and the processor are both hidden - no
         * daemon, and the processor switched off - the group it just appeared
         * in belongs to a column that is not on screen, and nothing would put
         * it there until the next poll. Cheap, and settles to the same answer
         * when the update that follows asks again.
         */
        this._syncColumns();
    }

    /*
     * One slider per monitor, rebuilt when the set of them changes.
     *
     * The set is not known when the menu is built and can change while it is
     * open - a monitor is plugged in, one that was asleep starts answering -
     * so this runs on every backlight change and the list only tears itself
     * down when the monitors are really different.
     *
     * A monitor past the tenth gets a line saying so beside the sliders that
     * can actually be presented. The note cannot stand alone: detection can
     * find more than ten displays while every one probed for brightness fails,
     * and a Brightness group containing only a limit note offers no control.
     */
    _syncMonitors() {
        if (!this._monitors)
            return;

        let entries = this._monitors.monitors
            .filter(monitor => monitor.available)
            .map(monitor => ({ key: "monitor:" + monitor.id, label: monitor.name,
                               control: monitor }));

        if (entries.length > 0 && this._monitors.hidden > 0)
            entries.push({
                key: "hidden",
                note: true,
                /* The limit rather than the overflow, because the limit is the
                 * part that is worth knowing: it is the same next time. */
                label: Translate.interpolate(
                    ngettext("Only the first %{count} monitor has a slider",
                             "Only the first %{count} monitors have a slider",
                             this._monitors.limit),
                    { count: this._monitors.limit }),
            });

        this._monitorList.sync(entries);
    }

    /* Drawn at the weight of a reading, "Only the first 10 monitors have a
     * slider" reads as an eleventh monitor called that. See NoteRow. */
    _createNote(text) {
        return new NoteRow(text);
    }

    _addBacklight(label, iconName, control) {
        let slider = new BacklightSlider(label, iconName, control);
        this._brightness.addMenuItem(slider);
        this._backlightSliders.push(slider);
        return slider;
    }

    /*
     * A column is only there while something in it is, and the rule goes
     * between the ones that are left.
     *
     * It is applied here rather than styled because St has no :first-child,
     * and because which column is leftmost is not fixed: a machine with no
     * profiles and no cpufreq leaves the devices at the edge, and a user who
     * has switched those off as well leaves the sensors there.
     *
     * The columns are not made equal. That was tried, by measuring the widest
     * and giving it to the others as a floor, and it cannot be done this way:
     * Clutter caches a preferred size until the next layout pass, so clearing
     * the last floor and measuring again in the same turn reads back the
     * floor rather than the content, and each poll set a floor a little wider
     * than the last. Every column ended up as wide as the widest thing in the
     * menu, which is what the measuring was meant to avoid. A column is
     * allowed its own width now, with a floor from the stylesheet so that a
     * short one does not look starved.
     */
    _syncColumns() {
        this._performanceColumn.actor.visible = this._profileGroup.heading.actor.visible ||
                                                this._cpuGroup.heading.actor.visible ||
                                                this._brightnessGroup.heading.actor.visible;
        this._deviceColumn.actor.visible = this._devices.visible;
        /* The supply line is inside the sensors group now, so it goes with it:
         * switching the sensors off takes the whole column, that line
         * included. On battery it is still in the panel tooltip, and the
         * battery itself is a row under Devices. */
        this._sensorColumn.actor.visible = this._sensors.visible;

        this._applyLayout();
    }

    /*
     * The room there is, from the applet, which is the only thing that can see
     * the monitor the menu will open on and what the desktop is scaling by.
     * Kept, because the columns can appear and disappear between one of these
     * and the next and the arrangement has to follow that too.
     */
    syncLayout(constraints) {
        if (constraints)
            this._constraints = constraints;
        this._applyLayout();
    }

    /*
     * Turn the two boxes, and put the rules where the columns actually meet.
     *
     * A divider is a vertical line between two columns side by side; stacked,
     * there is nothing beside them to divide, and what separates them is the
     * rule above. Which columns are on which row follows from the shelf they
     * were built on and from what is visible now, not from their position in
     * the list - hiding the middle column leaves the other two on different
     * shelves and they must not draw as though they were side by side.
     */
    _applyLayout() {
        let visible = this._columnList.filter(column => column.actor.visible);
        let plan = MenuLayout.plan(Object.assign({}, this._constraints || {},
                                                 { visibleColumns: visible.length }));
        this._columns.actor.set_vertical(plan.outerVertical);
        this._shelves[0].actor.set_vertical(plan.shelfVertical);

        let rows;
        if (!plan.outerVertical)
            rows = [visible];
        else if (!plan.shelfVertical)
            rows = this._shelves.map((shelf, index) =>
                visible.filter(column => column.shelf === index)).filter(row => row.length > 0);
        else
            rows = visible.map(column => [column]);

        rows.forEach((row, rowIndex) => {
            row.forEach((column, index) => {
                _setClass(column.actor, "powertoys-panel-divided", index > 0);
                _setClass(column.actor, "powertoys-panel-stacked",
                          index === 0 && rowIndex > 0);
            });
        });
        this._plan = plan;
    }

    update(data, options) {
        this.syncBacklights(options.externalDisplayMode);
        this._sensors.updateSummary(data, options);
        this._updateProfiles(data, options);
        this._devices.update(data, options);
        this._updateCpu(data, options);
        this._sensors.update(data, options);
        this._devices.updateChargeLimit(data, options);
        this._syncColumns();
    }

    _updateProfiles(data, options) {
        let view = ProfileView.menuView(data, options);

        this._profileGroup.setVisible(view.show);
        this._profileControl.sync(view.choices, view.active, view.editable);
        this._profileControl.actor.visible = view.showChoices;
        this._profileValueRow.setValue(view.valueText);
        this._profileValueRow.actor.visible = view.single;
        this._showRow(this._degradedRow, view.degradedText);
        this._showRow(this._holdsRow, view.holdsText);
    }

    /* A row with something to say, or no row. */
    _showRow(row, text) {
        if (text) {
            row.setValue(text);
            row.actor.show();
        } else {
            row.actor.hide();
        }
    }

    _updateCpu(data, options) {
        let show = options.showCpu && data.cpu.available;
        this._cpuGroup.setVisible(show);
        if (!show)
            return;

        /* While a privileged change is in flight there is a password dialog
         * on screen and a second click can only queue behind it, so the
         * controls say so rather than pretending to be ready. */
        let editable = options.privileged && !options.busy;
        let owned = Reading.profileOwnsGovernor(data);
        this._governorControl.sync(data.cpu.governors, data.cpu.governor, editable, !owned);
        this._energyControl.sync(data.cpu.energyPreferences, data.cpu.energyPreference,
                                 editable, !owned);

        let boost = Reading.boostView(data.cpu, editable);
        this._boostSwitch.actor.visible = boost.toggle;
        if (boost.toggle) {
            this._boostSwitch.setToggleState(boost.state);
            this._boostSwitch.setSensitive(boost.sensitive);
        }
        this._boostUnknownRow.actor.visible = boost.unknown;

        /* Under a daemon that owns cpufreq, and on a machine with no turbo
         * switch, this group has nothing left in it to head. */
        if (!boost.toggle && !boost.unknown && !this._governorControl.visible &&
            !this._energyControl.visible)
            this._cpuGroup.setVisible(false);
    }

}
