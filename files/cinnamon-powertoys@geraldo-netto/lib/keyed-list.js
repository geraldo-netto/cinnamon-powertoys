/*
 * cinnamon-powertoys - menu rows that follow a list of values.
 *
 * Tearing a section down on every poll would drop whatever the pointer is over
 * and make the menu flicker, so the widgets are rebuilt only when the set of
 * keys changes; the rest of the time the rows that are already there are
 * handed the new values. Each entry is an object carrying a "key" plus
 * whatever create and update need.
 *
 * It is the one thing in this applet that decides rather than draws - whether
 * a section is rebuilt or updated in place, which is the whole of what keeps
 * the menu from flickering - and it needs nothing of a menu but removeAll and
 * addMenuItem. So it is out here, where the deciding can be checked against a
 * section that is not a menu at all.
 */

const KeyedList = class KeyedList {
    constructor(section, create, update) {
        this._section = section;
        this._create = create;
        this._update = update || function () {};
        this._key = null;
        this._items = new Map();
    }

    /*
     * The set of keys, as one string that cannot be forged.
     *
     * Joining the keys with a separator is only safe while no key contains
     * one, and these keys are device paths, sensor ids and profile names -
     * none of which promises that. Counting each key's length in front of it
     * means no two different sets can produce the same string, whatever is in
     * them, so a set that has really changed can never read as unchanged and
     * leave the rows as they were.
     */
    _signature(entries) {
        return entries.map(entry => String(entry.key).length + ":" + entry.key).join("");
    }

    sync(entries) {
        let key = this._signature(entries);
        if (key !== this._key) {
            this._key = null;
            this._section.removeAll();
            this._items = new Map();
            this._build(entries);
            this._key = key;
        }
        for (let entry of entries)
            this._update(this._items.get(entry.key), entry);
    }

    /*
     * Every row of a new set, or none of them.
     *
     * The signature used to be recorded before the first row was built, so a
     * row that failed to build or to go in left the ones before it on screen
     * under a signature claiming the whole set, and the next sync with the
     * same keys saw nothing to do: the missing row never came back. The
     * signature is recorded only once every row is in; a failure empties the
     * section again - destroying a row that was built but never placed, which
     * nothing else owns - and is passed on, so the next refresh starts over.
     */
    _build(entries) {
        let item = null;
        try {
            for (let entry of entries) {
                item = this._create(entry);
                this._section.addMenuItem(item);
                this._items.set(entry.key, item);
                item = null;
            }
        } catch (error) {
            if (item && typeof item.destroy === "function") {
                try {
                    item.destroy();
                } catch (e) {
                    /* it is being discarded either way */
                }
            }
            this._items = new Map();
            this._section.removeAll();
            throw error;
        }
    }

    get items() {
        return Array.from(this._items.values());
    }
};
