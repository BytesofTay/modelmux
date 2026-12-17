/**
 * The structured-output benchmark task set.
 *
 * Each family has one JSON Schema and one instruction, and five inputs written to probe a
 * different weakness: date and number formats, decimal commas, unicode, corrections inside the
 * text, missing values that must be null, enums, nested objects, arrays, and a oneOf union.
 *
 * Every task carries a reference `answer` (checked against its schema by the tests) and a list
 * of `check` paths. Only those paths are graded for correctness, so free-text fields like a
 * title or summary can be worded any way. All people, companies and addresses are fictional.
 */

export interface BenchTask {
  id: string;
  family: string;
  instruction: string;
  input: string;
  schema: Record<string, unknown>;
  answer: unknown;
  /** Paths graded for correctness, e.g. "total", "condition.value", "items[].quantity". */
  check: string[];
}

interface Family {
  family: string;
  instruction: string;
  schema: Record<string, unknown>;
  check: string[];
  cases: { input: string; answer: unknown; check?: string[] }[];
}

const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const str = { type: "string" };
const nullableStr = { type: ["string", "null"] };
const nullableInt = { type: ["integer", "null"] };
const obj = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const families: Family[] = [
  {
    family: "meeting",
    instruction:
      "Extract the meeting from this message. Use 24-hour HH:MM time. If no year is given, assume 2027. If the message changes the plan, use the final plan.",
    schema: obj({
      title: str,
      date: DATE,
      start_time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
      duration_minutes: { type: "integer", minimum: 1 },
      attendees: { type: "array", items: str },
      location: nullableStr,
    }),
    check: ["date", "start_time", "duration_minutes"],
    cases: [
      {
        input:
          "Hi team, let's do the Q1 roadmap review on Tuesday, March 9, 2027 at 2:30 PM. It should take about an hour and a half. We'll meet in Conference Room B. Jordan and Wei, please bring the metrics. — Priya",
        answer: { title: "Q1 roadmap review", date: "2027-03-09", start_time: "14:30", duration_minutes: 90, attendees: ["Priya", "Jordan", "Wei"], location: "Conference Room B" },
      },
      {
        input: "Quick sync tomorrow? Actually no, make it Friday 12/3/2027, 9am sharp, 45 min, on Zoom. Just you and me. -Sam",
        answer: { title: "Sync", date: "2027-12-03", start_time: "09:00", duration_minutes: 45, attendees: ["Sam"], location: "Zoom" },
      },
      {
        input:
          "Original invite said 10:00 on 2027-05-04 for 30 minutes. UPDATE: moved to 3:15pm the same day, and extended to a full hour. Location TBD.",
        answer: { title: "Meeting", date: "2027-05-04", start_time: "15:15", duration_minutes: 60, attendees: [], location: null },
        check: ["date", "start_time", "duration_minutes", "location"],
      },
      {
        input: "Réunion budget : le 7 avril 2027 à 16h00, durée 2 heures, salle « Étoile ». Merci, Hélène et Zoë.",
        answer: { title: "Réunion budget", date: "2027-04-07", start_time: "16:00", duration_minutes: 120, attendees: ["Hélène", "Zoë"], location: "salle « Étoile »" },
      },
      {
        input: "Can we do 8:05 pm on Jan 15th? Should be a quick 20 minute phone call with Alex.",
        answer: { title: "Phone call", date: "2027-01-15", start_time: "20:05", duration_minutes: 20, attendees: ["Alex"], location: "Phone" },
      },
    ],
  },
  {
    family: "receipt",
    instruction: "Extract this receipt. unit_price is the price of ONE item. Dates are YYYY-MM-DD.",
    schema: obj({
      merchant: str,
      date: DATE,
      currency: { enum: ["USD", "EUR", "GBP", "JPY", "CAD"] },
      items: {
        type: "array",
        minItems: 1,
        items: obj({ name: str, quantity: { type: "integer", minimum: 1 }, unit_price: { type: "number", minimum: 0 } }),
      },
      total: { type: "number" },
    }),
    check: ["date", "currency", "items[].quantity", "items[].unit_price", "total"],
    cases: [
      {
        input: "CORNER CAFE\n2027-02-14\n2 x Latte @ 4.50\n1 x Croissant 3.25\nTOTAL USD 12.25",
        answer: { merchant: "Corner Cafe", date: "2027-02-14", currency: "USD", items: [{ name: "Latte", quantity: 2, unit_price: 4.5 }, { name: "Croissant", quantity: 1, unit_price: 3.25 }], total: 12.25 },
      },
      {
        input: "Bäckerei Müller · 03.03.2027\nBrezel ×3 — 0,90 €\nKaffee ×1 — 2,40 €\nSumme: 5,10 €",
        answer: { merchant: "Bäckerei Müller", date: "2027-03-03", currency: "EUR", items: [{ name: "Brezel", quantity: 3, unit_price: 0.9 }, { name: "Kaffee", quantity: 1, unit_price: 2.4 }], total: 5.1 },
      },
      {
        input: "TOKYO RAMEN 2027/06/01\nShoyu Ramen 1 ¥980\nGyoza 2 ¥450 each\nTotal ¥1,880",
        answer: { merchant: "Tokyo Ramen", date: "2027-06-01", currency: "JPY", items: [{ name: "Shoyu Ramen", quantity: 1, unit_price: 980 }, { name: "Gyoza", quantity: 2, unit_price: 450 }], total: 1880 },
      },
      {
        input: "HARDWARE DEPOT  4/22/2027\nScrews (box)  qty 4 ...... $11.96\nHammer  qty 1 ...... $18.50\nTotal $30.46",
        answer: { merchant: "Hardware Depot", date: "2027-04-22", currency: "USD", items: [{ name: "Screws (box)", quantity: 4, unit_price: 2.99 }, { name: "Hammer", quantity: 1, unit_price: 18.5 }], total: 30.46 },
      },
      {
        input: "The Crown Pub, 11 Nov 2027\n2 pints @ £5.60\n1 crisps @ £1.80\nTotal £13.00",
        answer: { merchant: "The Crown Pub", date: "2027-11-11", currency: "GBP", items: [{ name: "Pint", quantity: 2, unit_price: 5.6 }, { name: "Crisps", quantity: 1, unit_price: 1.8 }], total: 13 },
      },
    ],
  },
  {
    family: "job_post",
    instruction:
      "Extract this job posting. Salaries are yearly USD whole numbers, or null if not stated. years_experience is the minimum years required: 0 if none required, null if not mentioned.",
    schema: obj({
      title: str,
      company: str,
      remote: { enum: ["remote", "hybrid", "onsite"] },
      salary_min: nullableInt,
      salary_max: nullableInt,
      years_experience: nullableInt,
      skills: { type: "array", items: str },
    }),
    check: ["remote", "salary_min", "salary_max", "years_experience"],
    cases: [
      {
        input: "Acme Robotics is hiring a Backend Engineer (Python, PostgreSQL, AWS). Fully remote in the US. $120,000–$150,000/yr. 2+ years of experience.",
        answer: { title: "Backend Engineer", company: "Acme Robotics", remote: "remote", salary_min: 120000, salary_max: 150000, years_experience: 2, skills: ["Python", "PostgreSQL", "AWS"] },
      },
      {
        input: "Junior Frontend Developer at Bluebird Labs: hybrid (3 days/week in our Austin office). React + TypeScript. No experience required, new grads welcome! Pay: $85k-95k.",
        answer: { title: "Junior Frontend Developer", company: "Bluebird Labs", remote: "hybrid", salary_min: 85000, salary_max: 95000, years_experience: 0, skills: ["React", "TypeScript"] },
      },
      {
        input: "Data Analyst, Riverstone Health. On-site in Denver, CO. SQL, Tableau. Minimum 3 years. Competitive salary.",
        answer: { title: "Data Analyst", company: "Riverstone Health", remote: "onsite", salary_min: null, salary_max: null, years_experience: 3, skills: ["SQL", "Tableau"] },
      },
      {
        input: "Senior ML Engineer @ Northwind AI. Remote (anywhere in North America). $180K base, up to $210K for exceptional candidates. 5-7 years building ML systems. PyTorch, Kubernetes.",
        answer: { title: "Senior ML Engineer", company: "Northwind AI", remote: "remote", salary_min: 180000, salary_max: 210000, years_experience: 5, skills: ["PyTorch", "Kubernetes"] },
      },
      {
        input: "IT Support Technician, Lakeside College. Onsite. Salary $48,000 - $55,000 per year. At least 1 year of help-desk experience. Skills: Windows, Active Directory, ticketing systems.",
        answer: { title: "IT Support Technician", company: "Lakeside College", remote: "onsite", salary_min: 48000, salary_max: 55000, years_experience: 1, skills: ["Windows", "Active Directory", "Ticketing systems"] },
      },
    ],
  },
  {
    family: "support_ticket",
    instruction:
      "Classify this support ticket. priority: urgent = service down or money lost right now; high = the user is blocked; medium = degraded; low = a question or an idea.",
    schema: obj({
      category: { enum: ["billing", "bug", "feature_request", "account", "other"] },
      priority: { enum: ["low", "medium", "high", "urgent"] },
      sentiment: { enum: ["negative", "neutral", "positive"] },
      summary: { type: "string", maxLength: 200 },
    }),
    check: ["category", "sentiment"],
    cases: [
      {
        input: "I was charged twice for my March subscription!! Please refund the duplicate charge immediately.",
        answer: { category: "billing", priority: "urgent", sentiment: "negative", summary: "Customer was double-charged for March and wants a refund." },
      },
      {
        input: "Love the app! Would be amazing if you added dark mode someday.",
        answer: { category: "feature_request", priority: "low", sentiment: "positive", summary: "Requests a dark mode." },
      },
      {
        input: "Since the last update, the export button crashes the app every time I click it. I can't send reports to my boss.",
        answer: { category: "bug", priority: "high", sentiment: "negative", summary: "Export crashes the app since the last update." },
        check: ["category", "priority", "sentiment"],
      },
      {
        input: "How do I change the email address on my account?",
        answer: { category: "account", priority: "low", sentiment: "neutral", summary: "Asks how to change the account email." },
        check: ["category", "priority", "sentiment"],
      },
      {
        input: "Your checkout page is completely down. Customers are getting a 500 error and we're losing sales every minute.",
        answer: { category: "bug", priority: "urgent", sentiment: "negative", summary: "Checkout is down with 500 errors, losing sales." },
        check: ["category", "priority", "sentiment"],
      },
    ],
  },
  {
    family: "trading_rule",
    instruction:
      "Convert this trading rule to JSON. period is the indicator lookback in days, or null for plain price. Percentages are plain numbers (5 means 5%). position_size_pct is the share of the portfolio or position the trade uses; stop_loss_pct is null if none is given.",
    schema: obj({
      asset: { type: "string", pattern: "^[A-Z0-9.-]{1,10}$" },
      side: { enum: ["buy", "sell"] },
      condition: obj({
        indicator: { enum: ["rsi", "sma", "price"] },
        period: nullableInt,
        operator: { enum: ["above", "below", "crosses_above", "crosses_below"] },
        value: { type: "number" },
      }),
      position_size_pct: { type: "number", minimum: 0, maximum: 100 },
      stop_loss_pct: { type: ["number", "null"] },
    }),
    check: ["asset", "side", "condition.indicator", "condition.period", "condition.operator", "condition.value", "position_size_pct", "stop_loss_pct"],
    cases: [
      {
        input: "Buy AAPL when its 14-day RSI is below 30. Use 10% of the portfolio, stop loss at 5%.",
        answer: { asset: "AAPL", side: "buy", condition: { indicator: "rsi", period: 14, operator: "below", value: 30 }, position_size_pct: 10, stop_loss_pct: 5 },
      },
      {
        input: "Sell all of my TSLA if the price crosses below $200.",
        answer: { asset: "TSLA", side: "sell", condition: { indicator: "price", period: null, operator: "crosses_below", value: 200 }, position_size_pct: 100, stop_loss_pct: null },
      },
      {
        input: "Buy SPY when the 50-day simple moving average crosses above 450. Quarter-sized position, 8% stop.",
        answer: { asset: "SPY", side: "buy", condition: { indicator: "sma", period: 50, operator: "crosses_above", value: 450 }, position_size_pct: 25, stop_loss_pct: 8 },
      },
      {
        input: "Bitcoin (ticker BTC-USD): if the 7-day RSI is above 80, sell half the position.",
        answer: { asset: "BTC-USD", side: "sell", condition: { indicator: "rsi", period: 7, operator: "above", value: 80 }, position_size_pct: 50, stop_loss_pct: null },
      },
      {
        input: "Buy 2.5% worth of NVDA whenever the price is below 95.50, with a 3.75% stop.",
        answer: { asset: "NVDA", side: "buy", condition: { indicator: "price", period: null, operator: "below", value: 95.5 }, position_size_pct: 2.5, stop_loss_pct: 3.75 },
      },
    ],
  },
  {
    family: "address",
    instruction: 'Parse this US mailing address. state is the 2-letter code, postal_code is the 5-digit ZIP, unit is the apartment or suite (e.g. "Apt 4B") or null.',
    schema: obj({
      street: str,
      city: str,
      state: { type: "string", pattern: "^[A-Z]{2}$" },
      postal_code: { type: "string", pattern: "^\\d{5}$" },
      unit: nullableStr,
    }),
    check: ["city", "state", "postal_code"],
    cases: [
      { input: "1600 Elm Street Apt 4B, Springfield, Illinois 62704", answer: { street: "1600 Elm Street", city: "Springfield", state: "IL", postal_code: "62704", unit: "Apt 4B" } },
      { input: "ship to: 22 w. 5th ave suite 300 / new york ny 10011", answer: { street: "22 W 5th Ave", city: "New York", state: "NY", postal_code: "10011", unit: "Suite 300" } },
      {
        input: "742 Evergreen Terrace\nPortland, OR 97201-1234",
        answer: { street: "742 Evergreen Terrace", city: "Portland", state: "OR", postal_code: "97201", unit: null },
        check: ["city", "state", "postal_code", "unit"],
      },
      { input: "Attn: Receiving, 9 Ocean Blvd., Unit 12, Santa Monica, Calif., 90401", answer: { street: "9 Ocean Blvd", city: "Santa Monica", state: "CA", postal_code: "90401", unit: "Unit 12" } },
      {
        input: "500 Main St Austin Texas 78701 USA",
        answer: { street: "500 Main St", city: "Austin", state: "TX", postal_code: "78701", unit: null },
        check: ["city", "state", "postal_code", "unit"],
      },
    ],
  },
  {
    family: "recipe",
    instruction:
      "Extract this recipe. Countable things without a unit (eggs, avocados, tea bags) use unit \"piece\". Amounts like \"to taste\" or \"a pinch\" have amount null and unit null. Fractions become decimals.",
    schema: obj({
      name: str,
      servings: { type: "integer", minimum: 1 },
      ingredients: {
        type: "array",
        minItems: 1,
        items: obj({ item: str, amount: { type: ["number", "null"] }, unit: { enum: ["g", "kg", "ml", "l", "tsp", "tbsp", "cup", "piece", null] } }),
      },
      steps: { type: "array", minItems: 1, items: str },
    }),
    check: ["servings", "ingredients[].amount", "ingredients[].unit"],
    cases: [
      {
        input: "Pancakes (serves 4): 200 g flour, 300 ml milk, 2 eggs, 1 tbsp sugar. Whisk everything, rest 10 minutes, cook on a hot pan.",
        answer: { name: "Pancakes", servings: 4, ingredients: [{ item: "flour", amount: 200, unit: "g" }, { item: "milk", amount: 300, unit: "ml" }, { item: "eggs", amount: 2, unit: "piece" }, { item: "sugar", amount: 1, unit: "tbsp" }], steps: ["Whisk everything", "Rest 10 minutes", "Cook on a hot pan"] },
      },
      {
        input: "Guacamole for 6. 3 avocados, 1/2 cup diced onion, 2 tbsp lime juice, a pinch of salt. Mash and mix.",
        answer: { name: "Guacamole", servings: 6, ingredients: [{ item: "avocados", amount: 3, unit: "piece" }, { item: "diced onion", amount: 0.5, unit: "cup" }, { item: "lime juice", amount: 2, unit: "tbsp" }, { item: "salt", amount: null, unit: null }], steps: ["Mash and mix"] },
      },
      {
        input: "Iced tea, makes 8 servings: 2 l water, 6 tea bags, 100 g sugar, 1 lemon. Boil the water, steep 5 min, add sugar, chill.",
        answer: { name: "Iced tea", servings: 8, ingredients: [{ item: "water", amount: 2, unit: "l" }, { item: "tea bags", amount: 6, unit: "piece" }, { item: "sugar", amount: 100, unit: "g" }, { item: "lemon", amount: 1, unit: "piece" }], steps: ["Boil the water", "Steep 5 minutes", "Add sugar", "Chill"] },
      },
      {
        input: "Vinaigrette (2 servings): 3 tbsp olive oil, 1 tbsp vinegar, 1 tsp mustard, salt to taste. Shake in a jar.",
        answer: { name: "Vinaigrette", servings: 2, ingredients: [{ item: "olive oil", amount: 3, unit: "tbsp" }, { item: "vinegar", amount: 1, unit: "tbsp" }, { item: "mustard", amount: 1, unit: "tsp" }, { item: "salt", amount: null, unit: null }], steps: ["Shake in a jar"] },
      },
      {
        input: "Rice for a crowd (serves 12): 1.5 kg rice, 2.25 l water, 1 tsp salt. Rinse, then simmer covered for 18 minutes.",
        answer: { name: "Rice for a crowd", servings: 12, ingredients: [{ item: "rice", amount: 1.5, unit: "kg" }, { item: "water", amount: 2.25, unit: "l" }, { item: "salt", amount: 1, unit: "tsp" }], steps: ["Rinse", "Simmer covered for 18 minutes"] },
      },
    ],
  },
  {
    family: "tool_call",
    instruction: "Pick the one tool that handles this request and fill in its arguments. Today is 2027-01-10. Airports are 3-letter IATA codes.",
    schema: {
      oneOf: [
        obj({ tool: { const: "get_weather" }, args: obj({ city: str, unit: { enum: ["celsius", "fahrenheit"] } }) }),
        obj({
          tool: { const: "search_flights" },
          args: obj({ from: { type: "string", pattern: "^[A-Z]{3}$" }, to: { type: "string", pattern: "^[A-Z]{3}$" }, date: DATE, passengers: { type: "integer", minimum: 1 } }),
        }),
        obj({ tool: { const: "set_reminder" }, args: obj({ text: str, datetime: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$" } }) }),
      ],
    },
    check: ["tool"],
    cases: [
      {
        input: "What's the weather in Chicago? Give it to me in Fahrenheit.",
        answer: { tool: "get_weather", args: { city: "Chicago", unit: "fahrenheit" } },
        check: ["tool", "args.city", "args.unit"],
      },
      {
        input: "Find flights from LAX to JFK on Feb 2, 2027 for 3 people.",
        answer: { tool: "search_flights", args: { from: "LAX", to: "JFK", date: "2027-02-02", passengers: 3 } },
        check: ["tool", "args.from", "args.to", "args.date", "args.passengers"],
      },
      {
        input: "Remind me to call the dentist on January 12th at 9:30 in the morning.",
        answer: { tool: "set_reminder", args: { text: "Call the dentist", datetime: "2027-01-12T09:30" } },
        check: ["tool", "args.datetime"],
      },
      {
        input: "Is it going to be cold in Berlin? Metric please.",
        answer: { tool: "get_weather", args: { city: "Berlin", unit: "celsius" } },
        check: ["tool", "args.city", "args.unit"],
      },
      {
        input: "Me and my two kids need to fly Seattle (SEA) to Honolulu (HNL) on 2027-03-20.",
        answer: { tool: "search_flights", args: { from: "SEA", to: "HNL", date: "2027-03-20", passengers: 3 } },
        check: ["tool", "args.from", "args.to", "args.date", "args.passengers"],
      },
    ],
  },
  {
    family: "profile",
    instruction: "Extract a profile from this bio. years_experience is null if not stated. degree must be one of the enum values; year is null if not stated.",
    schema: obj({
      name: str,
      current_title: str,
      years_experience: nullableInt,
      languages: { type: "array", items: str },
      education: {
        type: "array",
        items: obj({ school: str, degree: { enum: ["associate", "bachelor", "master", "phd", "certificate", "other"] }, year: nullableInt }),
      },
    }),
    check: ["years_experience", "education[].degree", "education[].year"],
    cases: [
      {
        input: "Dana Kim is a Staff Engineer with 12 years in industry. She speaks English and Korean. B.S. Computer Science, University of Somewhere (2012); M.S. Statistics, Lakeview University (2015).",
        answer: { name: "Dana Kim", current_title: "Staff Engineer", years_experience: 12, languages: ["English", "Korean"], education: [{ school: "University of Somewhere", degree: "bachelor", year: 2012 }, { school: "Lakeview University", degree: "master", year: 2015 }] },
      },
      {
        input: "Marco Ruiz: bootcamp grad (CodeForge certificate, 2026) turned junior developer. Speaks Spanish and English.",
        answer: { name: "Marco Ruiz", current_title: "Junior Developer", years_experience: null, languages: ["Spanish", "English"], education: [{ school: "CodeForge", degree: "certificate", year: 2026 }] },
      },
      {
        input: "Dr. Amara Osei, Principal Scientist. PhD in Chemistry, 2009, Northgate Institute; BSc 2004 from Coastline University. 15 years of research experience. Fluent in English, French and Twi.",
        answer: { name: "Amara Osei", current_title: "Principal Scientist", years_experience: 15, languages: ["English", "French", "Twi"], education: [{ school: "Northgate Institute", degree: "phd", year: 2009 }, { school: "Coastline University", degree: "bachelor", year: 2004 }] },
      },
      {
        input: "Lee Chen started coding at community college (A.S. in Computer Science, Valley College) and has worked as a QA analyst for 3 years.",
        answer: { name: "Lee Chen", current_title: "QA Analyst", years_experience: 3, languages: [], education: [{ school: "Valley College", degree: "associate", year: null }] },
      },
      {
        input: "Sam Patel, product designer, 7 years experience. No formal degree listed. Languages: English, Hindi, Gujarati.",
        answer: { name: "Sam Patel", current_title: "Product Designer", years_experience: 7, languages: ["English", "Hindi", "Gujarati"], education: [] },
        check: ["years_experience", "education", "languages"],
      },
    ],
  },
  {
    family: "review",
    instruction: "Analyze this product review. rating is the star rating the reviewer gave. mentions_price is true if the review talks about price or value for money.",
    schema: obj({
      rating: { type: "integer", minimum: 1, maximum: 5 },
      pros: { type: "array", items: str },
      cons: { type: "array", items: str },
      would_recommend: { type: "boolean" },
      mentions_price: { type: "boolean" },
    }),
    check: ["rating", "would_recommend", "mentions_price"],
    cases: [
      {
        input: "5 stars. Battery lasts forever and the screen is gorgeous. Pricey, but worth every penny. Buying one for my sister too.",
        answer: { rating: 5, pros: ["Long battery life", "Gorgeous screen"], cons: ["Pricey"], would_recommend: true, mentions_price: true },
      },
      {
        input: "2/5. The blender is loud and leaked after a week. Would not buy again.",
        answer: { rating: 2, pros: [], cons: ["Loud", "Leaked after a week"], would_recommend: false, mentions_price: false },
      },
      {
        input: "Solid 4 out of 5. Comfortable headphones, decent bass, case feels cheap. For $40 you can't go wrong, I'd recommend them.",
        answer: { rating: 4, pros: ["Comfortable", "Decent bass"], cons: ["Case feels cheap"], would_recommend: true, mentions_price: true },
      },
      {
        input: "One star. Arrived broken. Customer service never replied. Avoid.",
        answer: { rating: 1, pros: [], cons: ["Arrived broken", "No customer service reply"], would_recommend: false, mentions_price: false },
      },
      {
        input: "3 stars. Does the job, nothing special, and setup took a while. I'd still recommend it to a beginner.",
        answer: { rating: 3, pros: ["Does the job"], cons: ["Nothing special", "Slow setup"], would_recommend: true, mentions_price: false },
      },
    ],
  },
];

export const tasks: BenchTask[] = families.flatMap((f) =>
  f.cases.map((c, i) => ({
    id: `${f.family}-${i + 1}`,
    family: f.family,
    instruction: f.instruction,
    input: c.input,
    schema: f.schema,
    answer: c.answer,
    check: c.check ?? f.check,
  })),
);

export const familyNames = families.map((f) => f.family);
