import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import * as ReactI18next from "react-i18next";
import { clientDom, loadClientModule, settlePromises } from "../../lib/feed-beacon.test-helpers";
import { isOAuthAuthorizeQuery } from "../../lib/oauth-authorize";

test("cards OAuth consent lists publish as the sole cannot restriction without claiming balance is hidden", async () => {
  const originalFetch = globalThis.fetch;
  const env = clientDom({
    fetch: (async () => ({
      ok: true,
      json: async () => ({ data: { name: "Antigravity", firstParty: false, scopes: ["cards"] } }),
    })) as unknown as typeof fetch,
  });
  env.dom.reconfigure({
    url: "https://yumina.io/oauth/consent?client_id=test-ai&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&scope=cards&sig=test",
  });

  const root = createRoot(env.dom.window.document.getElementById("root")!);
  try {
    const authZh = JSON.parse(readFileSync(new URL("../../locales/zh/auth.json", import.meta.url), "utf8"));
    const i18n = createInstance();
    await i18n.init({ lng: "zh", resources: { zh: { auth: authZh } }, defaultNS: "auth" });
    const { OAuthConsentPage } = loadClientModule<{ OAuthConsentPage: ComponentType }>(
      new URL("./oauth-consent-page.tsx", import.meta.url),
      {
        "react-i18next": ReactI18next,
        "@/lib/auth-client": {
          authClient: { oauth2: { consent: async () => ({}) } },
          useSession: () => ({ data: { user: { name: "Creator" } } }),
        },
        "@/lib/oauth-authorize": { isOAuthAuthorizeQuery },
        "./auth-layout": { AuthLayout: ({ children }: { children: ReactNode }) => createElement("div", null, children) },
      },
    );
    await act(async () => {
      root.render(createElement(ReactI18next.I18nextProvider, { i18n }, createElement(OAuthConsentPage)));
      await settlePromises();
    });
    const text = env.dom.window.document.body.textContent ?? "";
    assert.match(text, /发布卡/);
    assert.doesNotMatch(text, /看到或修改你的密码、余额和账号设置/);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    env.restore();
  }
});
