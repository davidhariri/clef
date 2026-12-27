import { publicLink } from "./rich-reply.ts";

export function linksTo(text: string, host: string) {
  return (
    publicLink(`https://${host}/`) &&
    Array.from(text.matchAll(/https?:\/\/[^\s<>()[\]"`]+/gi)).some(
      ([address]) => URL.parse(address)?.hostname === host,
    )
  );
}
