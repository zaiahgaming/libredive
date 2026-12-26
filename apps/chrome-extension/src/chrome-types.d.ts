/**
 * Minimal, strict TypeScript declarations for Manifest V3 chrome.* APIs used
 * by the LibreDive Browser Bridge extension (zero external @types/chrome dep).
 */

declare namespace chrome {
  namespace runtime {
    interface Manifest {
      version: string;
      name: string;
    }
    interface MessageSender {
      tab?: tabs.Tab;
      frameId?: number;
      id?: string;
      url?: string;
    }
    interface InstalledDetails {
      reason: 'install' | 'update' | 'chrome_update' | 'shared_module_update';
      previousVersion?: string;
    }
    const lastError: { message?: string } | undefined;
    function getManifest(): Manifest;
    function getURL(path: string): string;
    function sendMessage<T = unknown>(message: unknown): Promise<T>;
    const onInstalled: {
      addListener(callback: (details: InstalledDetails) => void): void;
    };
    const onStartup: {
      addListener(callback: () => void): void;
    };
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void | Promise<unknown>,
      ): void;
    };
  }

  namespace storage {
    interface StorageArea {
      get<T = Record<string, unknown>>(
        keys?: string | string[] | Record<string, unknown> | null,
      ): Promise<T>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    interface StorageChange {
      oldValue?: unknown;
      newValue?: unknown;
    }
    const local: StorageArea;
    const session: StorageArea;
    const onChanged: {
      addListener(
        callback: (changes: Record<string, StorageChange>, areaName: string) => void,
      ): void;
    };
  }

  namespace alarms {
    interface Alarm {
      name: string;
      scheduledTime: number;
      periodInMinutes?: number;
    }
    interface AlarmCreateInfo {
      when?: number;
      delayInMinutes?: number;
      periodInMinutes?: number;
    }
    function create(name: string, alarmInfo: AlarmCreateInfo): Promise<void> | void;
    function get(name: string): Promise<Alarm | undefined>;
    const onAlarm: {
      addListener(callback: (alarm: Alarm) => void): void;
    };
  }

  namespace tabs {
    interface Tab {
      id?: number;
      windowId?: number;
      active?: boolean;
      url?: string;
      title?: string;
      status?: string;
    }
    interface QueryInfo {
      active?: boolean;
      currentWindow?: boolean;
      lastFocusedWindow?: boolean;
    }
    interface ActiveInfo {
      tabId: number;
      windowId: number;
    }
    interface TabChangeInfo {
      status?: string;
      url?: string;
      title?: string;
    }
    function query(queryInfo: QueryInfo): Promise<Tab[]>;
    function get(tabId: number): Promise<Tab>;
    function create(createProperties: { url?: string; active?: boolean }): Promise<Tab>;
    function sendMessage<T = unknown>(tabId: number, message: unknown): Promise<T>;
    const onActivated: {
      addListener(callback: (activeInfo: ActiveInfo) => void): void;
    };
    const onUpdated: {
      addListener(callback: (tabId: number, changeInfo: TabChangeInfo, tab: Tab) => void): void;
    };
  }

  namespace scripting {
    interface InjectionTarget {
      tabId: number;
      allFrames?: boolean;
    }
    interface ScriptInjection {
      target: InjectionTarget;
      files?: string[];
      func?: (...args: unknown[]) => unknown;
      args?: unknown[];
    }
    function executeScript(injection: ScriptInjection): Promise<unknown[]>;
  }

  namespace action {
    function setBadgeText(details: { text?: string; tabId?: number }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
    function setTitle(details: { title: string; tabId?: number }): Promise<void>;
  }
}
