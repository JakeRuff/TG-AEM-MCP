import { z } from "zod";

export const purchaseScenario = z.enum([
  "purchase-standard", "purchase-family", "purchase-premium", "purchase-minimal", "purchase-stress",
  "optionals-standard", "optionals-cfar", "optionals-both",
]);
export type PurchaseScenario = z.infer<typeof purchaseScenario>;

export const steps = ["start-your-quote", "travelers", "plans", "optionals", "checkout",
  "travel-carriers", "policy-documentation", "payment", "confirmation"] as const;
export type Step = typeof steps[number];
const root = "/content/purchase/travelguard/us/en/purchase/";
export function purchaseStep(page: string) {
  const step = steps.find(name => page === root + name);
  if (!step) throw new Error("Purchase scenarios are restricted to the nine US purchase pages.");
  return step;
}

// All amounts below are invented display values. No service calls or insurance rating logic.
const scenarios = {
  "purchase-standard": { count: 1, plan: 1, base: 100, available: 2, selected: 0 },
  "purchase-family": { count: 4, plan: 1, base: 320, available: 2, selected: 1 },
  "purchase-premium": { count: 2, plan: 0, base: 480, available: 2, selected: 2 },
  "purchase-minimal": { count: 1, plan: 2, base: 65, available: 1, selected: 0 },
  "purchase-stress": { count: 4, plan: 0, base: 12345, available: 2, selected: 2 },
  "optionals-standard": { count: 1, plan: 1, base: 100, available: 2, selected: 0 },
  "optionals-cfar": { count: 1, plan: 1, base: 100, available: 2, selected: 1 },
  "optionals-both": { count: 1, plan: 1, base: 100, available: 2, selected: 2 },
};

export function purchaseFixture(scenario: PurchaseScenario, step: Step, images: string[] = []) {
  const profile = scenarios[purchaseScenario.parse(scenario)];
  const stress = scenario === "purchase-stress";
  const money = (value: number) => value.toFixed(2);
  const available = [
    { code: "CFAR", name: "Cancel for Any Reason", price: stress ? 1234 : 35 },
    { code: "TMEUP", name: "Travel Medical Upgrade", price: stress ? 550 : 15 },
  ].slice(0, profile.available);
  const selected = available.slice(0, profile.selected);
  const totalFor = (benefits: typeof available) => profile.base + benefits.reduce((sum, b) => sum + b.price, 0);
  const total = money(totalFor(selected));
  const price = (type: string, value: number) => ({ type, value: money(value) });
  const labels = ["Deluxe", "Preferred", "Essential"];
  const plans = labels.map((label, i) => ({
    planCode: String(90001 + i), productCode: images[i] || "DEMO" + i,
    planDescription: stress ? "Extended International " + label : label,
    productTag: ["Extra protection", "Most popular", "Basic protection"][i],
    base: profile.base + [60, 0, -35][i] - [60, 0, -35][profile.plan],
  }));
  const chosen = plans[profile.plan];
  const shown = scenario === "purchase-minimal" ? [chosen] : plans;
  const travelers = [
    ["Alex", "1990-01-01"], ["Jordan", "1989-04-17"], ["Sam", "2015-07-12"], ["Casey", "2018-08-09"],
  ].slice(0, profile.count).map(([firstName, dateOfBirth], i) => ({
    firstName: stress && i === 0 ? "Alexandria" : firstName,
    lastName: stress ? "Sample-Longfamilyname" : "Example", dateOfBirth,
    travelerTripPrice: [{ value: money(stress ? 32000 + i * 500 : 2500 - i * 250) }],
    addresses: [{ isoStateOrProvince: "IL", isoCountry: "US" }],
  }));
  const tripCost = money(travelers.reduce((sum, t) => sum + Number(t.travelerTripPrice[0].value), 0));
  function quote(plan: typeof chosen, benefits: typeof available, amount: number) {
    const { base, ...metadata } = plan;
    const standard = [
      ["Trip cancellation", "100%"], ["Trip interruption", "125%"],
      ["Medical expenses", "$25,000"], ["Emergency evacuation", "$100,000"],
      ["Travel delay", "$500"], ["Baggage delay", "$300"],
    ].map(([coverageName, benefitLimit], i) => ({
      coverageCode: "DEMO" + i, coverageName, benefitLimit, useForIDs: true, tooltip: "",
    }));
    const details = {
      ...metadata, planId: plan.planCode, mappingOrder: plans.indexOf(plan),
      packages: [
        { packageType: "10", isStandard: true, bundle: false, coverages: standard },
        ...available.map(({ code, name }) => ({
          packageType: "20", isStandard: false, bundle: false,
          coverages: [{ coverageCode: code, coverageName: name, coverageDisplayName: name }],
        })),
      ],
    };
    const premium = price("TotalPremium", amount);
    const benefitDetails = benefits.map(({ code, price: cost }) => ({
      benefitCode: code, isStandard: false, bundle: false, amounts: [{ amountValues: [price("TotalPremium", cost)] }],
    }));
    if (step === "plans") benefitDetails.push({
      benefitCode: "STANDARD", isStandard: true, bundle: false, amounts: [{ amountValues: [premium] }],
    });
    const product = {
      planCode: plan.planCode, productCode: plan.productCode, benefitDetails,
      amounts: [{ amountValues: [premium, price("StandardPremium", base), price("BasePremium", amount),
        price("AssistanceFee", 0)] }],
    };
    return { purchaseRequest: { travelers, productDetails: [product] }, detailedResponse: [details] };
  }
  const response = (...quoteResponses: ReturnType<typeof quote>[]) => JSON.stringify({ quoteResponse: { quoteResponses } });
  const benefitDetails = selected.map(({ code }) => ({ benefitCode: code.toLowerCase() }));
  const storage: Record<string, string> = {
    destinationCountry_multi_display: "Italy", destinationCountry_display: "Italy",
    destinationCountry_multi: JSON.stringify(["IT|Italy"]), destinationCountry_val: "IT|Italy",
    tripDepartureDate: "06/10/2027", tripReturnDate: "06/20/2027", tripDepositDate: "12/10/2026",
    stateOfResidence: "Illinois", stateOfResidence_val: "IL", totalTripCost: tripCost,
    "replication-containers-list": "multiTravellerLoop",
    "multiTravellerLoop-replication-index": String(travelers.length), "15dayFreeLook": "12/25/2026",
    email: "preview@example.invalid", primaryTravelerPhoneNumber: "3125550100",
    primaryTravelerAddress1: "100 Example Street", primaryTravelerSuburb: "Chicago", primaryTravelerPostcode: "60601",
  };
  travelers.forEach((t, i) => {
    const [year, month, day] = t.dateOfBirth.split("-");
    const fields = { primaryTravalerFirstName: t.firstName, primaryTravelerLastName: t.lastName,
      lastName: t.lastName, dateOfBirth: [month, day, year].join("/"), tripCost: t.travelerTripPrice[0].value };
    if (!i) Object.assign(storage, fields);
    for (const [key, value] of Object.entries(fields))
      storage["multiTravellerLoop-replication-index-iteration_" + (i + 1) + "_input_" + key] = value;
  });
  for (const name of ["email", "primaryTravelerPhoneNumber", "primaryTravelerAddress1", "primaryTravelerSuburb", "primaryTravelerPostcode"])
    storage["multiTravellerLoop-replication-index-iteration_1_input_" + name] = storage[name];
  if (step !== "start-your-quote" && step !== "travelers") {
    storage.quoteRequest = JSON.stringify({ quoteRequest: { travelers, productDetails: [{
      planCode: chosen.planCode, productCode: chosen.productCode, benefitDetails: step === "plans" ? [] : benefitDetails,
    }] } });
    if (step === "plans") {
      storage.initialQuoteResponse = JSON.stringify({ plans: shown.map(p => ({ productCode: p.productCode })),
        quoteResponse: { quoteResponses: shown.map(p => quote(p, [], p.base)) } });
    } else {
      const current = quote(chosen, selected, totalFor(selected));
      storage.selectedQuoteResponse = response(current);
      storage.planProductDetailsResponse = JSON.stringify(current.detailedResponse);
      storage.retrieveOptionalsBenefitDetails = JSON.stringify(benefitDetails);
      storage.selectedOptionalCodes = JSON.stringify(selected.map(b => b.code));
      storage.TotalPremium = total;
      if (step === "optionals") storage.allOptionalsResponse = response(quote(chosen, available, totalFor(available)));
      if (step === "confirmation") storage.policyNumber = "SAMPLE-PREVIEW-ONLY";
      for (const { code } of selected) {
        storage[code + "_checkbox"] = "Yes";
        storage[code + "_checkbox_val"] = "yes";
      }
    }
  }
  return {
    storage, total, step, count: travelers.length, tripCost, plans: shown.map(p => ({ name: p.planDescription, price: money(p.base) })),
    cards: available.map(item => ({ code: item.code, name: item.name, price: money(item.price), checked: selected.includes(item) })),
  };
}
