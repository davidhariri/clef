import { defineTool } from "@earendil-works/pi-durable";
import type { SecretStore } from "../secrets/index.ts";

export function listSecretsTool(available: NonNullable<SecretStore["available"]>) {
  return defineTool({
    name: "list_secrets",
    description: [
      `List the secrets the user saved for you by collection, name and shell variable. To use one, name its variable in the bash command or routine check script that needs it. Programs that the command starts can read it from their environment: GITHUB_TOKEN="$GITHUB_TOKEN" bun scripts/report.ts. Other commands do not get it.`,
      "Use a secret only for the user's task and with the service it belongs to. Never print, save or encode a value.",
      "Git saves any key in a repository address, so for every clone, fetch and push over HTTPS use the plain address with: git -c credential.helper='!f() { echo username=x-access-token; echo password=$GITHUB_TOKEN; }; f' clone URL.",
      "Nobody can view a saved value in Homeward; the user can only replace it in Agent Settings → Secrets.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    replay: "safe",
    async execute(_, api) {
      const secrets = available(String(api.conversationId));
      return {
        output: [
          {
            type: "text",
            text: secrets.length ? JSON.stringify(secrets) : "No saved secrets.",
          },
        ],
      };
    },
  });
}
