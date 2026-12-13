import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Keyboard, type KeyboardInfo } from '@capacitor/keyboard';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { ref } from 'vue';

/**
 * 软键盘响应式状态
 */
export const isKeyboardVisible = ref(false);
export const keyboardHeight = ref(0);

/**
 * 原生平台能力管理服务
 */
export class NativeService {
  /**
   * 初始化所有原生核心能力
   */
  static async init(): Promise<void> {
    if (!Capacitor.isNativePlatform()) {
      // 非原生平台（Web端）保持降级运行
      return;
    }

    await this.initStatusBar();
    await this.initKeyboard();
  }

  // ==========================================
  // 1. 状态栏自适应 (Status Bar)
  // ==========================================

  /**
   * 初始化状态栏自适应
   */
  static async initStatusBar(): Promise<void> {
    try {
      if (!Capacitor.isPluginAvailable('StatusBar')) return;

      // 不覆盖 WebView，避免顶部被挖孔/状态栏遮挡内容
      if (Capacitor.getPlatform() === 'android') {
        await StatusBar.setOverlaysWebView({ overlay: false });
      }

      // 首次根据系统主题设置
      const darkModeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      await this.updateStatusBarStyle(darkModeMediaQuery.matches);

      // 动态监听系统深色模式切换
      darkModeMediaQuery.addEventListener('change', async (e) => {
        await this.updateStatusBarStyle(e.matches);
      });
    } catch (err) {
      console.warn('[NativeService] Failed to init StatusBar:', err);
    }
  }

  /**
   * 根据主题刷新状态栏样式
   * @param isDark 是否为深色模式
   */
  static async updateStatusBarStyle(isDark: boolean): Promise<void> {
    try {
      if (!Capacitor.isPluginAvailable('StatusBar')) return;

      if (isDark) {
        // 深色背景 -> 状态栏图标/文字使用浅色
        await StatusBar.setStyle({ style: Style.Dark });
        if (Capacitor.getPlatform() === 'android') {
          await StatusBar.setBackgroundColor({ color: '#121212' });
        }
      } else {
        // 浅色背景 -> 状态栏图标/文字使用深色
        await StatusBar.setStyle({ style: Style.Light });
        if (Capacitor.getPlatform() === 'android') {
          await StatusBar.setBackgroundColor({ color: '#ffffff' });
        }
      }
    } catch (err) {
      console.warn('[NativeService] Failed to update StatusBar style:', err);
    }
  }

  // ==========================================
  // 2. 软键盘弹起避让与监听 (Keyboard)
  // ==========================================

  /**
   * 初始化软键盘事件监听
   */
  static async initKeyboard(): Promise<void> {
    try {
      if (!Capacitor.isPluginAvailable('Keyboard')) return;

      await Keyboard.addListener('keyboardWillShow', (info: KeyboardInfo) => {
        isKeyboardVisible.value = true;
        keyboardHeight.value = info.keyboardHeight;
      });

      await Keyboard.addListener('keyboardDidHide', () => {
        isKeyboardVisible.value = false;
        keyboardHeight.value = 0;
      });
    } catch (err) {
      console.warn('[NativeService] Failed to init Keyboard listeners:', err);
    }
  }

  /**
   * 隐藏软键盘
   */
  static async hideKeyboard(): Promise<void> {
    try {
      if (Capacitor.isPluginAvailable('Keyboard')) {
        await Keyboard.hide();
      }
    } catch (err) {
      console.warn('[NativeService] Failed to hide keyboard:', err);
    }
  }

  // ==========================================
  // 3. 原生触感震动反馈 (Haptics)
  // ==========================================

  /**
   * 触发撞击触感 (Impact)
   * @param style 强度级别：LIGHT(轻), MEDIUM(中), HEAVY(重)
   */
  static async impact(style: ImpactStyle = ImpactStyle.Light): Promise<void> {
    try {
      if (Capacitor.isPluginAvailable('Haptics')) {
        await Haptics.impact({ style });
        return;
      }
    } catch (err) {
      console.warn('[NativeService] Haptics impact error:', err);
    }

    // Web 优雅降级
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      const duration = style === ImpactStyle.Heavy ? 30 : style === ImpactStyle.Medium ? 20 : 10;
      navigator.vibrate(duration);
    }
  }

  /**
   * 触发提示音效/震动 (Notification)
   * @param type 类型：SUCCESS(成功), WARNING(警告), ERROR(失败)
   */
  static async notification(type: NotificationType = NotificationType.Success): Promise<void> {
    try {
      if (Capacitor.isPluginAvailable('Haptics')) {
        await Haptics.notification({ type });
        return;
      }
    } catch (err) {
      console.warn('[NativeService] Haptics notification error:', err);
    }

    // Web 优雅降级
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      if (type === NotificationType.Success) {
        navigator.vibrate([15, 30, 20]);
      } else if (type === NotificationType.Warning) {
        navigator.vibrate([30, 40, 30]);
      } else {
        navigator.vibrate([40, 50, 40, 50, 40]);
      }
    }
  }

  /**
   * 触发选项切换微触感 (Selection)
   */
  static async selectionChanged(): Promise<void> {
    try {
      if (Capacitor.isPluginAvailable('Haptics')) {
        await Haptics.selectionChanged();
        return;
      }
    } catch (err) {
      console.warn('[NativeService] Haptics selection error:', err);
    }

    // Web 优雅降级
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(5);
    }
  }
}

export { ImpactStyle, NotificationType };
