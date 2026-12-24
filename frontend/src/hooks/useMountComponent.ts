import AppConfigProvider from "@/components/AppConfigProvider.vue";
import { sleep } from "@/tools/common";
import { createApp, h, ref, type App, type Component } from "vue";

/**
 * Mount a component as its own Vue app at the end of <body>.
 *
 * A separate app does not inherit what App.vue provides, so the component is
 * wrapped in AppConfigProvider here: it gets the same ant-design-vue locale and
 * theme as the main app, and must not wrap itself again.
 */
function mountStandalone(component: Component, props: Record<string, any>) {
  const div = document.createElement("div");
  document.body.appendChild(div);
  const instance = ref();
  const app = createApp({
    render: () =>
      h(AppConfigProvider, null, {
        default: () => h(component, { ...props, ref: instance })
      })
  });
  app.mount(div);
  const destroy = () => {
    app.unmount();
    div.remove();
  };
  return { app, div, instance: instance.value, destroy };
}

export function useMountComponent(data: Record<string, any> = {}) {
  let isOpen = false;
  const mount = <T>(component: Component) => {
    if (isOpen) return;
    isOpen = true;
    return new Promise<T>((resolve) => {
      const { destroy } = mountStandalone(component, {
        ...data,
        async destroyComponent(delay = 1000) {
          await sleep(delay);
          destroy();
          isOpen = false;
        },
        emitResult(data: T) {
          isOpen = false;
          resolve(data);
        }
      });
    });
  };

  const load = <T extends Component>(component: Component): T => {
    const { component: mountedComponent } = loadApp<T>(component);
    return mountedComponent;
  };

  const loadApp = <T extends Component>(
    component: Component
  ): { component: T; app: App; div: HTMLDivElement; destroyFc: () => void } => {
    const { app, div, instance, destroy } = mountStandalone(component, {
      ...data,
      async destroyComponent(delay = 1000) {
        await sleep(delay);
        destroy();
      }
    });
    return {
      component: instance,
      app,
      div,
      destroyFc: destroy
    };
  };

  return {
    mount,
    load,
    loadApp
  };
}
