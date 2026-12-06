import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as FileUtils from 'resource:///org/gnome/shell/misc/fileUtils.js';

const BUS_NAME = 'org.gnome.SettingsDaemon.Power';
const OBJECT_PATH = '/org/gnome/SettingsDaemon/Power';

// Fade between backlight levels instead of jumping: quick when the light comes up (the user is typing), slower when
// it goes down (idle, brighter room). One write per frame, only when the integer percentage changes.
const FADE_FRAME_MS = 16;
const FADE_UP_MS = 250;
const FADE_DOWN_MS = 700;

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class KeyboardBacklightDbus {
  constructor() {
    this._proxy = null;
    this._fadeId = 0;
    this._propsChangedId = 0;
    // Called when gsd-power publishes or changes Steps (it appears on the bus, or its keyboard becomes ready)
    this.onStepsChanged = null;
  }

  async connect() {
    const BrightnessInterface = FileUtils.loadInterfaceXML(
      'org.gnome.SettingsDaemon.Power.Keyboard'
    );
    const BrightnessProxy = Gio.DBusProxy.makeProxyWrapper(BrightnessInterface);

    this._proxy = await new Promise((resolve, reject) => {
      new BrightnessProxy(Gio.DBus.session, BUS_NAME, OBJECT_PATH, (proxy, error) => {
        if (error) {
          reject(error);
        } else {
          resolve(proxy);
        }
      });
    });
    this._propsChangedId = this._proxy.connect('g-properties-changed', (_proxy, changed) => {
      if (changed.lookup_value('Steps', null)) {
        this.onStepsChanged?.();
      }
    });
  }

  get Steps() {
    return this._proxy?.Steps || 1;
  }

  set BrightnessLevel(level) {
    if (this.Steps < 2) {
      console.warn('Keyboard backlight not available');
      return;
    }

    // first step is "off" state, thus excluded from scale value calculation
    const value = Math.round(100 / (this.Steps - 1) * level);
    this._fadeTo(Math.max(0, Math.min(100, value)));
  }

  _fadeTo(target) {
    this._stopFade();
    const from = this._proxy.Brightness;
    if (typeof from !== 'number' || from < 0 || from === target) {
      this._proxy.Brightness = target;
      return;
    }

    const up = target > from;
    const duration = up ? FADE_UP_MS : FADE_DOWN_MS;
    const ease = up ? easeOutCubic : easeInOutCubic;
    const start = GLib.get_monotonic_time();
    let written = from;
    this._fadeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FADE_FRAME_MS, () => {
      const t = Math.min(1, (GLib.get_monotonic_time() - start) / 1000 / duration);
      const value = t < 1 ? Math.round(from + (target - from) * ease(t)) : target;
      if (value !== written) {
        this._proxy.Brightness = value;
        written = value;
      }
      if (t < 1) {
        return GLib.SOURCE_CONTINUE;
      }
      this._fadeId = 0;
      return GLib.SOURCE_REMOVE;
    });
  }

  _stopFade() {
    if (this._fadeId) {
      GLib.source_remove(this._fadeId);
      this._fadeId = 0;
    }
  }

  destroy() {
    this._stopFade();
    if (this._propsChangedId) {
      this._proxy?.disconnect(this._propsChangedId);
      this._propsChangedId = 0;
    }
    this.onStepsChanged = null;
    this._proxy = null;
  }
}
