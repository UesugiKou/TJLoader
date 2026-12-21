import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import { chipScrollDirective } from './directives/chipScroll';
import { initTheme } from './services/theme';

import { IonicVue } from '@ionic/vue';

/* Core CSS required for Ionic components to work properly */
import '@ionic/vue/css/core.css';

/* Basic CSS for apps built with Ionic */
import '@ionic/vue/css/normalize.css';
import '@ionic/vue/css/structure.css';
import '@ionic/vue/css/typography.css';

/* Optional CSS utils that can be commented out */
import '@ionic/vue/css/padding.css';
import '@ionic/vue/css/float-elements.css';
import '@ionic/vue/css/text-alignment.css';
import '@ionic/vue/css/text-transformation.css';
import '@ionic/vue/css/flex-utils.css';
import '@ionic/vue/css/display.css';

/**
 * Ionic Dark Mode
 * -----------------------------------------------------
 * For more info, please see:
 * https://ionicframework.com/docs/theming/dark-mode
 */

/* 深色调色板走 class 切换（ion-palette-dark），由主题服务按
   自动/浅色/深色解析后与 tj-theme-dark 同开同关，支持手动深浅。 */
import '@ionic/vue/css/palettes/dark.class.css';

/* Theme variables */
import './theme/variables.css';

// 主题先于首帧应用（同步读镜像），避免深色闪白。
initTheme();

const app = createApp(App);
const pinia = createPinia();

app.use(IonicVue);
app.use(pinia);
app.use(router);
app.directive('chip-scroll', chipScrollDirective);

// 挂载必须是幂等的：isReady() 的 then 与超时兜底可能先后触发，只挂载一次。
let mounted = false;
function mountApp() {
  if (mounted) return;
  mounted = true;
  app.mount('#app');
}

// 兜底：初始导航一旦挂起或失败（如 auth 初始化阻塞），isReady() 永不
// resolve，应用会永久白屏（见 whitescreen-diagnose-2026-12-09）。失败或
// 5 秒超时都先挂载应用，路由随后自行完成首次导航，绝不阻塞渲染。
const readyTimeout = setTimeout(() => {
  console.warn('[main] router.isReady() 超时（5s），先挂载应用');
  mountApp();
}, 5000);

router
  .isReady()
  .then(() => {
    clearTimeout(readyTimeout);
    mountApp();
  })
  .catch((err) => {
    clearTimeout(readyTimeout);
    console.warn('[main] router.isReady() 失败，仍挂载应用:', err);
    mountApp();
  });
