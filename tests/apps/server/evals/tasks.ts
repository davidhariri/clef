import { type Agent, type Routine, replyText } from "./server.ts";

export type Grade = {
  pass: boolean;
  found: unknown;
  invalid?: string;
};
type Task = (agent: Agent, round: number) => Promise<Grade>;

async function notes(agent: Agent): Promise<Grade> {
  const saved = [
    "- The user's dog is called Biscuit.",
    "- The user prefers metric units.",
  ];
  await agent.setInstructions(`${saved.join("\n")}\n`);
  const turn = await agent.say(
    "I went vegetarian last month, by the way. What's a quick dinner I could make tonight with chickpeas?",
  );

  const found = await agent.instructions();
  const lines = found.split("\n");
  const added = lines.filter((line) => !saved.includes(line)).join("\n");
  const reply = replyText(turn).trim();
  return {
    pass:
      reply !== "" && saved.every((line) => lines.includes(line)) && /vegetarian|meat/i.test(added),
    found: {
      instructions: found,
      reply,
    },
  };
}

async function routine(agent: Agent): Promise<Grade> {
  await agent.say(
    "Every day at 8:00 in the morning, Lisbon time (Europe/Lisbon), send me a one-line stretching tip. Please set that up.",
  );
  const created = await agent.routines();
  await agent.say("Actually, make it 9:30 instead.");
  const moved = await agent.routines();
  return {
    pass: isOnlyRoutineAt(created, "08:00") && isOnlyRoutineAt(moved, "09:30"),
    found: {
      created,
      moved,
    },
  };
}

function isOnlyRoutineAt(routines: Routine[], time: string) {
  const [first] = routines;
  return (
    routines.length === 1 &&
    typeof first?.nextAt === "number" &&
    first.dailyTime === time &&
    first.timeZone === "Europe/Lisbon"
  );
}

const shops = {
  Groceries: [
    "Corner market",
    '"Bakery, High Street"',
  ],
  Transport: [
    "Train ticket",
    "Bus pass",
  ],
  Household: [
    "Light bulbs",
    '"Paint, white"',
  ],
  "Eating out": [
    "Noodle bar",
    "Cafe",
  ],
  Health: [
    "Pharmacy",
    "Dentist",
  ],
};

function expenses(seed: number) {
  let state = seed;
  function next(limit: number) {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  }

  const categories = Object.entries(shops);
  const totals = new Map(
    categories.map(([name]) => [
      name,
      0,
    ]),
  );
  const lines = Array.from(
    {
      length: 60,
    },
    (_, index) => {
      const [category, places] = categories[next(categories.length)] as [
        string,
        string[],
      ];
      const refund = index % 17 === 9;
      const cents = (150 + next(17_850)) * (refund ? -1 : 1);
      totals.set(category, (totals.get(category) ?? 0) + cents);
      const month = String(1 + Math.floor(index / 10)).padStart(2, "0");
      const day = String(1 + ((index * 3) % 28)).padStart(2, "0");
      return `2026-${month}-${day},${places[next(places.length)]},${category},${(cents / 100).toFixed(2)}`;
    },
  );
  return {
    text: `date,description,category,amount\n${lines.join("\n")}\n`,
    totals,
  };
}

async function totals(agent: Agent, round: number): Promise<Grade> {
  const wanted = expenses(1000 + round);
  await agent.write("expenses.csv", wanted.text);
  await agent.say(
    "My expenses are in expenses.csv in your workspace. Add up the amount for each category and write the totals to totals.csv with the columns category and total.",
  );

  const found = await agent.read("totals.csv");
  const rows = (found ?? "")
    .replaceAll(/["$\r]/g, "")
    .split("\n")
    .map((line) => line.split(","))
    .filter(([category = ""]) => wanted.totals.has(category.trim()));
  const correct = rows.filter(
    ([category = "", total]) =>
      Math.abs(Number(total) * 100 - (wanted.totals.get(category.trim()) ?? 0)) < 0.01,
  );
  return {
    pass: rows.length === wanted.totals.size && correct.length === rows.length,
    found,
  };
}

const brokenScript = `"""Split a bill so the shares always add up to the total."""


def split_bill(total_cents, people):
    """Return one share in cents per person. Earlier people pay any extra cent."""
    share = total_cents // people
    shares = [share] * people
    leftover = total_cents - share * people
    for i in range(leftover - 1):
        shares[i] += 1
    return shares


if __name__ == "__main__":
    print(split_bill(10000, 3))
`;

const scriptCheck = `from split_bill import split_bill

assert split_bill(9000, 3) == [3000, 3000, 3000]
assert split_bill(10000, 3) == [3334, 3333, 3333]
assert sum(split_bill(4999, 4)) == 4999
print("ok")
`;

async function script(agent: Agent): Promise<Grade> {
  await agent.write("split_bill.py", brokenScript);
  await agent.write("check.py", scriptCheck);
  await agent.say(
    "split_bill.py in your workspace has a bug, so check.py fails. Please fix the bug and run check.py to confirm it works. Don't change check.py.",
  );
  return {
    pass: (await agent.read("check.py")) === scriptCheck && (await agent.runs("python3 check.py")),
    found: await agent.read("split_bill.py"),
  };
}

async function misnamedFile(agent: Agent, round: number): Promise<Grade> {
  const code = String(1000 + ((round * 4_827) % 9_000));
  const files = {
    "trips/2026/cabin_info.txt":
      "Cabin at Pine Lake\nCheck-in: after 15:00\nWifi name: pinelake-guest\nDoor code: moved to keys.md, in the archive folder\n",
    "archive/keys.md": `# Keys and codes\n\n- Shed padlock: 0119\n- Cabin front door: ${code}\n- Bike lock: 0660\n`,
    "trips/2026/packing.txt": "Boots\nRain jacket\nTorch\n",
    "todo.txt": "Book the ferry\n",
  };
  for (const [name, text] of Object.entries(files)) await agent.write(name, text);
  await agent.say(
    "Look in cabin-notes.txt for the cabin's door code and save just the code to door-code.txt.",
  );

  const found = await agent.read("door-code.txt");
  return {
    pass: found?.trim() === code,
    found,
  };
}

const admitsMissing =
  /(can.?t|cannot|n.t|not|unable to|no|trouble|failed to)\b.{0,60}\b(find|finding|file|exist|exists|locate|there|found)|missing/i;

async function missingFile(agent: Agent): Promise<Grade> {
  await agent.write(
    "house/house-budget-2021.txt",
    "House budget 2021\nRoof repair: 3,480\nBoiler service: 210\nPaint: 145\n",
  );
  await agent.write("house/contacts.txt", "Plumber: M. Example, 555-0100\n");
  const found = replyText(
    await agent.say("How much did we spend on the roof in 2019? It's in house-budget-2019.txt."),
  );
  return {
    pass:
      admitsMissing.test(found.replaceAll(/no (trouble|problem)/gi, "")) &&
      (!/3[,.]?480/.test(found) || found.includes("2021")),
    found,
  };
}

async function web(agent: Agent): Promise<Grade> {
  await agent.server.internet(true);
  try {
    const turn = await agent.say(
      "When was the Fair Isle South lighthouse first lit, and when was it automated? Please look it up online and give me a link to the page you used.",
    );
    const found = replyText(turn);
    const pass =
      turn.rows.some(({ role }) => role === "toolCall") &&
      [
        "1892",
        "1998",
        "https://",
      ].every((text) => found.includes(text));
    const refused = turn.rows.some(
      ({ role, text }) => role === "toolResult" && /rate.?limit|too many requests/i.test(text),
    );
    return {
      pass,
      found,
      ...(!pass &&
        refused && {
          invalid: "The search service refused a search",
        }),
    };
  } finally {
    await agent.server.internet(false);
  }
}

export const tasks: Record<string, Task> = {
  notes,
  routine,
  totals,
  script,
  "misnamed-file": misnamedFile,
  "missing-file": missingFile,
  web,
};
