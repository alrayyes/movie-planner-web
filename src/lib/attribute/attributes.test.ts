import { describe, expect, test } from "bun:test";
import type { LoggedViewing } from "../caldav/types";
import {
  ATTRIBUTE_KINDS,
  ATTRIBUTES,
  attributeHref,
  attributeSpelling,
  attributeValues,
  countAttributeValues,
} from "./attributes";

function viewing(overrides: Partial<LoggedViewing>): LoggedViewing {
  return {
    uid: "uid",
    title: "Title",
    start: "2024-01-01T00:00:00.000Z",
    end: "2024-01-01T01:00:00.000Z",
    medium: "cinema",
    ...overrides,
  };
}

describe("attributeValues", () => {
  test("splits a comma-separated field into individual values", () => {
    const v = viewing({ movieCountry: "United Kingdom, France" });
    expect(attributeValues(v, "movieCountry")).toEqual(["United Kingdom", "France"]);
  });

  test("a single value with no comma returns one value", () => {
    const v = viewing({ director: "Denis Villeneuve" });
    expect(attributeValues(v, "director")).toEqual(["Denis Villeneuve"]);
  });

  test("a missing field returns an empty list", () => {
    const v = viewing({});
    expect(attributeValues(v, "actor")).toEqual([]);
  });

  test("reads actors under the actor kind, and genre under the genre kind", () => {
    const v = viewing({ actors: "Timothée Chalamet, Zendaya", genre: "Action, Drama" });
    expect(attributeValues(v, "actor")).toEqual(["Timothée Chalamet", "Zendaya"]);
    expect(attributeValues(v, "genre")).toEqual(["Action", "Drama"]);
  });

  test("reads movieLanguage under the movieLanguage kind", () => {
    const v = viewing({ movieLanguage: "English, French" });
    expect(attributeValues(v, "movieLanguage")).toEqual(["English", "French"]);
  });

  // #535: rated is single-valued (never comma-separated), but
  // splitMultiValue already returns a comma-free string as a
  // single-element array, so this needed no new logic of its own.
  test("reads rated under the rated kind, as a single value", () => {
    const v = viewing({ rated: "PG-13" });
    expect(attributeValues(v, "rated")).toEqual(["PG-13"]);
  });

  test("reads keywords under the keyword kind, comma-split", () => {
    const v = viewing({ keywords: "desert, prophecy, revenge" });
    expect(attributeValues(v, "keyword")).toEqual(["desert", "prophecy", "revenge"]);
  });

  // #535: releasedYear/releasedMonth are computed from `released` via
  // parseReleasedDate, not read off a raw field.
  test("extracts the released year and month from the released field", () => {
    const v = viewing({ released: "22 Oct 2021" });
    expect(attributeValues(v, "releasedYear")).toEqual(["2021"]);
    expect(attributeValues(v, "releasedMonth")).toEqual(["2021-10"]);
  });

  test("a missing or unparsable released field returns an empty list for both", () => {
    expect(attributeValues(viewing({}), "releasedYear")).toEqual([]);
    expect(attributeValues(viewing({}), "releasedMonth")).toEqual([]);
    expect(attributeValues(viewing({ released: "Coming soon" }), "releasedYear")).toEqual([]);
    expect(attributeValues(viewing({ released: "Coming soon" }), "releasedMonth")).toEqual([]);
  });
});

describe("attributeHref", () => {
  test("links to the detail page with the value under the same param name the overview filter uses", () => {
    expect(attributeHref("director", "Denis Villeneuve")).toBe(
      "/director?director=Denis%20Villeneuve",
    );
    expect(attributeHref("actor", "Zendaya")).toBe("/actor?actor=Zendaya");
    expect(attributeHref("genre", "Action")).toBe("/genre?genre=Action");
    expect(attributeHref("movieCountry", "United Kingdom")).toBe(
      "/movie-country?movieCountry=United%20Kingdom",
    );
    expect(attributeHref("movieLanguage", "English")).toBe("/movie-language?movieLanguage=English");
  });

  test("encodes special characters in the value", () => {
    expect(attributeHref("genre", "Action & Adventure")).toBe(
      "/genre?genre=Action%20%26%20Adventure",
    );
  });

  // #535: rated's listing path ("/rated") and detail path ("/rating")
  // deliberately differ in word form, unlike the other eight kinds
  // (director/directors, keyword/keywords, …) — see attributes.ts's own
  // comment on the `rated` config entry.
  test("rated's detail path differs from its listing path", () => {
    expect(attributeHref("rated", "PG-13")).toBe("/rating?rated=PG-13");
  });

  test("links released year/month to their own dedicated pages", () => {
    expect(attributeHref("releasedYear", "2021")).toBe("/released-year?releasedYear=2021");
    expect(attributeHref("releasedMonth", "2021-10")).toBe("/released-month?releasedMonth=2021-10");
  });
});

describe("ATTRIBUTES", () => {
  test("every kind's own config key matches its own kind", () => {
    for (const kind of ATTRIBUTE_KINDS) {
      expect(ATTRIBUTES[kind].kind).toBe(kind);
    }
  });

  test("every listing and detail path is unique across all ten attributes", () => {
    const paths = ATTRIBUTE_KINDS.flatMap((kind) => [
      ATTRIBUTES[kind].listingPath,
      ATTRIBUTES[kind].detailPath,
    ]);
    expect(new Set(paths).size).toBe(paths.length);
  });

  // #535: every kind sets exactly one of field/extract — never both,
  // never neither — so attributeValues always has exactly one way to
  // find a kind's values.
  test("every kind sets exactly one of field or extract", () => {
    for (const kind of ATTRIBUTE_KINDS) {
      const config = ATTRIBUTES[kind];
      expect(Boolean(config.field) !== Boolean(config.extract)).toBe(true);
    }
  });
});

describe("ATTRIBUTES labels and paths", () => {
  test("every kind carries its own listing path, detail path and labels", () => {
    const table = Object.fromEntries(
      ATTRIBUTE_KINDS.map((kind) => [
        kind,
        [
          ATTRIBUTES[kind].listingPath,
          ATTRIBUTES[kind].detailPath,
          ATTRIBUTES[kind].plural,
          ATTRIBUTES[kind].singular,
        ],
      ]),
    );
    expect(table).toEqual({
      director: ["/directors", "/director", "Directors", "Director"],
      actor: ["/actors", "/actor", "Actors", "Actor"],
      genre: ["/genres", "/genre", "Genres", "Genre"],
      movieCountry: ["/movie-countries", "/movie-country", "Movie countries", "Movie country"],
      movieLanguage: ["/movie-languages", "/movie-language", "Movie languages", "Movie language"],
      rated: ["/rated", "/rating", "Ratings", "Rating"],
      keyword: ["/keywords", "/keyword", "Keywords", "Keyword"],
      releasedYear: ["/released-years", "/released-year", "Released years", "Released year"],
      releasedMonth: ["/released-months", "/released-month", "Released months", "Released month"],
      roomType: ["/room-types", "/room-type", "Room types", "Room type"],
    });
  });
});

describe("room type values", () => {
  test("is one value, trimmed, even with a comma in the name", () => {
    expect(attributeValues(viewing({ roomType: " Dome, 360 " }), "roomType")).toEqual([
      "Dome, 360",
    ]);
  });

  test("is no value when the viewing has no room type", () => {
    expect(attributeValues(viewing({}), "roomType")).toEqual([]);
    expect(attributeValues(viewing({ roomType: "  " }), "roomType")).toEqual([]);
  });
});

describe("countAttributeValues", () => {
  const counts = (roomTypes: (string | undefined)[]) =>
    countAttributeValues(
      roomTypes.map((roomType) => viewing({ roomType })),
      "roomType",
    );

  test("orders by count, then name", () => {
    expect(counts(["Dome 360", "4DX", "IMAX", "IMAX", undefined])).toEqual([
      { value: "IMAX", count: 2 },
      { value: "4DX", count: 1 },
      { value: "Dome 360", count: 1 },
    ]);
  });

  test("counts spellings that differ in capitals as one room type", () => {
    expect(counts(["laser ultra", "Laser Ultra"])).toEqual([{ value: "Laser Ultra", count: 2 }]);
  });

  test("shows a built-in type by its built-in spelling", () => {
    expect(counts(["imax"])).toEqual([{ value: "IMAX", count: 1 }]);
  });

  test("leaves the spellings of other attributes apart", () => {
    const viewings = [viewing({ director: "ann lee" }), viewing({ director: "Ann Lee" })];

    expect(countAttributeValues(viewings, "director")).toHaveLength(2);
  });
});

describe("attributeSpelling", () => {
  const viewings = [viewing({ roomType: "laser ultra" }), viewing({ roomType: "Laser Ultra" })];

  test("gives a room type the spelling the list uses", () => {
    expect(attributeSpelling(viewings, "roomType", "laser ultra")).toBe("Laser Ultra");
  });

  test("keeps another attribute's value as asked for", () => {
    expect(attributeSpelling([viewing({ director: "Ann Lee" })], "director", "ann lee")).toBe(
      "ann lee",
    );
  });
});
