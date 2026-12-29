import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";

const sharedPermission = defineDoc<{
  internet: boolean;
}>({
  kind: "clef.web",
  version: 2,
  scope: "session",
  checkpointWhen: () => false,
  initial: () => ({
    internet: false,
  }),
  migrate: (value) => ({
    internet: value.webSearch === true && value.webRead === true,
  }),
});

export async function allAgentsHadInternet(harness: Harness) {
  return (await harness.snapshot(sharedPermission, BACKGROUND_CONTEXT))?.internet === true;
}
