import { describe, expect, test } from "bun:test";
import {
  roomTypeDisplay,
  roomTypeFieldShown,
  roomTypeKey,
  roomTypeOptions,
  roomTypesInUse,
  roomTypeToSave,
} from "./room-type";

const BUILT_IN = ["IMAX", "Dolby Cinema", "Dolby Atmos", "4DX", "ScreenX"];

describe("roomTypeOptions", () => {
  test("trims a stored type and skips a blank one", () => {
    expect(roomTypeOptions(["   ", "  Laser  ", undefined])).toEqual([
      ...roomTypeOptions([]),
      "Laser",
    ]);
  });

  test("offers the built-in types when no viewing has one", () => {
    expect(roomTypeOptions([undefined, ""])).toEqual(BUILT_IN);
  });

  test("adds the types in use after the built-in ones, in name order", () => {
    expect(roomTypeOptions(["Laser Ultra", "Dome 360"])).toEqual([
      ...BUILT_IN,
      "Dome 360",
      "Laser Ultra",
    ]);
  });

  test("doesn't list a built-in type again for its capitals or spaces", () => {
    expect(roomTypeOptions(["imax", " dolby cinema "])).toEqual(BUILT_IN);
  });

  test("lists one entry for a custom type stored in two capitalisations", () => {
    const expected = [...BUILT_IN, "Laser Ultra"];
    expect(roomTypeOptions(["Laser Ultra", "laser ultra"])).toEqual(expected);
    expect(roomTypeOptions(["laser ultra", "Laser Ultra"])).toEqual(expected);
  });
});

describe("roomTypeDisplay", () => {
  test("shows a built-in type in its own spelling", () => {
    expect(roomTypeDisplay("imax")).toBe("IMAX");
  });

  test("shows a custom type as it's listed, or as stored without a list", () => {
    expect(roomTypeDisplay("laser ultra", ["Laser Ultra"])).toBe("Laser Ultra");
    expect(roomTypeDisplay("laser ultra")).toBe("laser ultra");
  });

  test("keys a type by its name, ignoring capitals and stray spaces", () => {
    expect(roomTypeKey(" Laser Ultra ")).toBe("laser ultra");
  });
});

describe("logging a viewing", () => {
  test("shows the field for Cinema, including a blank medium", () => {
    expect(roomTypeFieldShown("Cinema")).toBe(true);
    expect(roomTypeFieldShown("cinema ")).toBe(true);
    expect(roomTypeFieldShown("")).toBe(true);
    expect(roomTypeFieldShown("Streaming")).toBe(false);
  });

  test("saves the choice for Cinema and none for another medium", () => {
    expect(roomTypeToSave("IMAX", "Cinema")).toBe("IMAX");
    expect(roomTypeToSave("", "Cinema")).toBeUndefined();
    expect(roomTypeToSave("IMAX", "Streaming")).toBeUndefined();
  });
});

describe("editing a viewing that started as Cinema", () => {
  const original = { medium: "Cinema", roomType: "IMAX" };

  test("clears the type when saved on another medium", () => {
    expect(roomTypeFieldShown("Streaming", original)).toBe(false);
    expect(roomTypeToSave("IMAX", "Streaming", original)).toBeUndefined();
  });

  test("treats a blank medium as Cinema", () => {
    expect(roomTypeFieldShown("Streaming", { medium: "", roomType: "IMAX" })).toBe(false);
  });
});

describe("editing a viewing that started on another medium with a type", () => {
  const original = { medium: "Festival", roomType: "imax" };

  test("keeps the field and the type on any medium", () => {
    for (const medium of ["Festival", "Streaming", "Cinema"]) {
      expect(roomTypeFieldShown(medium, original)).toBe(true);
      expect(roomTypeToSave("imax", medium, original)).toBe("imax");
    }
  });

  test("removes the type when No room type is picked", () => {
    expect(roomTypeToSave("", "Festival", original)).toBeUndefined();
  });

  test("hides the field for one that had no type", () => {
    expect(roomTypeFieldShown("Festival", { medium: "Festival" })).toBe(false);
  });
});

describe("roomTypesInUse", () => {
  test("lists only the types a viewing carries, one per key", () => {
    expect(roomTypesInUse(["imax", undefined, "laser ultra", " ", "Laser Ultra", "IMAX"])).toEqual([
      "IMAX",
      "Laser Ultra",
    ]);
  });

  test("lists none when no viewing has one", () => {
    expect(roomTypesInUse([undefined, ""])).toEqual([]);
  });
});
