import { describe, expect, test } from "bun:test";
import { addMedium, addVenues, learnPicklists, replaceVenue } from "./picklist-changes";
import type { Picklists } from "./types";

const LISTS: Picklists = {
  media: ["cinema"],
  venues: [{ name: "Tuschinski" }, { name: "De Munt" }],
};

describe("addMedium", () => {
  test("appends a new medium", () => {
    expect(addMedium("VHS")(LISTS)).toEqual({ ...LISTS, media: ["cinema", "VHS"] });
  });

  test("leaves the lists alone when it is already there", () => {
    expect(addMedium("cinema")(LISTS)).toBe(LISTS);
  });
});

describe("addVenues", () => {
  test("appends only the venues that aren't listed yet", () => {
    const next = addVenues([{ name: "De Munt" }, { name: "Eye" }])(LISTS);

    expect(next.venues).toEqual([...LISTS.venues, { name: "Eye" }]);
  });

  test("fills in what a listed venue lacks, without overwriting anything", () => {
    const eye = { name: "Eye", city: "Amsterdam", country: undefined };
    const listed = { media: [], venues: [eye, { name: "De Munt" }] };

    const next = addVenues([{ name: "Eye", city: "Elsewhere", country: "NL" }])(listed);

    expect(next.venues).toEqual([
      { name: "Eye", city: "Amsterdam", country: "NL" },
      { name: "De Munt" },
    ]);
  });

  test("leaves the lists alone when all are already there", () => {
    expect(addVenues([{ name: "De Munt" }])(LISTS)).toBe(LISTS);
  });
});

describe("replaceVenue", () => {
  test("replaces the venue of the same name, in place", () => {
    const next = replaceVenue({ name: "Tuschinski", city: "Amsterdam" })(LISTS);

    expect(next.venues).toEqual([{ name: "Tuschinski", city: "Amsterdam" }, { name: "De Munt" }]);
  });

  test("overwrites details the listed venue already has", () => {
    const listed = { media: [], venues: [{ name: "Eye", city: "Rotterdam" }, { name: "De Munt" }] };

    const next = replaceVenue({ name: "Eye", city: "Amsterdam" })(listed);

    expect(next.venues).toEqual([{ name: "Eye", city: "Amsterdam" }, { name: "De Munt" }]);
  });

  test("adds the venue when the list read doesn't have it", () => {
    expect(replaceVenue({ name: "Eye" })(LISTS).venues).toEqual([...LISTS.venues, { name: "Eye" }]);
  });
});

describe("learnPicklists", () => {
  test("adds a new medium and venue", () => {
    expect(learnPicklists("VHS", "Eye")(LISTS)).toEqual({
      media: ["cinema", "VHS"],
      venues: [...LISTS.venues, { name: "Eye" }],
    });
  });

  test("leaves the lists alone when there is nothing new", () => {
    expect(learnPicklists("cinema", "De Munt")(LISTS)).toBe(LISTS);
    expect(learnPicklists("", undefined)(LISTS)).toBe(LISTS);
  });
});
