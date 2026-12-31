import { dispatch } from "../../packages/contract/routes.mjs";
import { identity } from "../../services/identity/index.mjs";

export default {
  fetch(request, env, ctx) {
    const MAIL = {
      send: async (to, code) => {
        const result = await env.INBOX.fetch("https://inbox.example.test/", {
          method: "POST",
          body: JSON.stringify({ to, code }),
        });
        if (!result.ok) throw Error("mail");
      },
    };
    return dispatch({ identity })(request, { ...env, MAIL }, ctx);
  },
};
