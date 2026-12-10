import { describe, expect, it } from "vitest";
import { caretOutside, dropMarkers, insertMarker, markersAsNames, markersIn, resolveEdit, shiftMarkers } from "./attachmentMarkers";

describe("attachment markers", () => {
  it("goes where the caret is, spaced from the words around it", () => {
    expect(insertMarker("para esta imagen", 16, 1)).toEqual({ text: "para esta imagen [[1]] ", caret: 23 });
    expect(insertMarker("", 0, 1)).toEqual({ text: "[[1]] ", caret: 6 });
    const mid = insertMarker("cuadre con esta", 6, 2);
    expect(mid.text).toBe("cuadre [[2]] con esta");
    expect(mid.text.slice(0, mid.caret)).toBe("cuadre [[2]]");
  });

  it("two files attached at once follow each other", () => {
    const first = insertMarker("compara", 7, 1);
    const second = insertMarker(first.text, first.caret, 2);
    expect(second.text).toBe("compara [[1]] [[2]] ");
  });

  it("a removed file takes its marker out and the later ones move down", () => {
    expect(dropMarkers("para [[1]] haz que cuadre con [[2]] y [[3]]", [1])).toBe("para haz que cuadre con [[1]] y [[2]]");
    expect(dropMarkers("[[1]] [[2]] [[3]] ", [1, 3])).toBe("[[1]] ");
    expect(dropMarkers("al final [[2]]", [2])).toBe("al final");
  });

  it("only numbers are markers: a note link stays", () => {
    expect(markersIn("ver [[Plan de pruebas]] y [[2]]")).toEqual(new Set([2]));
    expect(dropMarkers("[[Notas]] [[1]] ", [1])).toBe("[[Notas]] ");
  });

  it("shifts the markers of a draft behind files put back in front", () => {
    expect(shiftMarkers("con [[1]] y [[2]]", 2)).toBe("con [[3]] y [[4]]");
  });

  it("a marker is one piece: a backspace on its last bracket takes all of it, never leaving [[n]", () => {
    const before = "hola [[1]] y más";
    const next = "hola [[1] y más";
    expect(resolveEdit(before, next, 1)).toEqual({ text: "hola y más", caret: 5, lost: [1] });
  });

  it("deleting from inside or across a marker takes it whole and renumbers the rest", () => {
    // A Delete on its first bracket, with [[2]] after it moving down to [[1]].
    expect(resolveEdit("[[1]] mira [[2]] ", "[1]] mira [[2]] ", 2)).toEqual({ text: "mira [[1]] ", caret: 0, lost: [1] });
    // A selection from the middle of one word into the marker.
    expect(resolveEdit("uno [[1]] dos", "unodos", 1)?.text).toBe("unodos");
  });

  it("text typed inside a marker lands after it", () => {
    expect(resolveEdit("a [[1]] b", "a [[1x]] b", 1)).toEqual({ text: "a [[1]]x b", caret: 8, lost: [] });
  });

  it("an edit that touches no marker stands as it is", () => {
    expect(resolveEdit("a [[1]] b", "a [[1]] bc", 1)).toBeNull();
    // A number with no file behind it is the person's own text.
    expect(resolveEdit("a [[4]] b", "a [[4] b", 1)).toBeNull();
  });

  it("a caret never stays inside a marker: after it, or before it when walking left", () => {
    expect(caretOutside("a [[1]] b", 4, 1, 2)).toBe(7);
    expect(caretOutside("a [[1]] b", 6, 1, 7)).toBe(2);
    expect(caretOutside("a [[1]] b", 7, 1, 6)).toBeNull();
  });

  it("writes each marker with a file as that file's name and leaves the others", () => {
    expect(markersAsNames("mira [[1]] y [[3]]", [{ name: "captura.png" }])).toBe("mira [captura.png] y [[3]]");
  });
});
