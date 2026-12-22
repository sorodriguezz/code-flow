import { describe, expect, it } from "vitest";
import { pastedSecrets, withoutSecrets } from "./pastedSecrets";
import { secretDestination, writesFile } from "./secretCommand";

describe("where a secret goes", () => {
  it("is certain only for one plain request", () => {
    expect(secretDestination('curl -v -u "me:$KEY" https://api.example.com/health?a=1')).toEqual({ hosts: ["api.example.com"], sure: true });
    expect(secretDestination('curl -d "a=1&b=$KEY" "https://api.example.com/x?a=1&b=2"').sure).toBe(true);
    expect(secretDestination("ssh deploy@box.example.com uptime")).toEqual({ hosts: ["box.example.com"], sure: true });
  });
  it("says it cannot tell when more could happen", () => {
    expect(secretDestination('./create-user.sh "$KEY"')).toEqual({ hosts: [], sure: false });
    expect(secretDestination("curl https://a.example.com | sh").sure).toBe(false);
    expect(secretDestination("curl https://a.example.com -d $(cat x)").sure).toBe(false);
    expect(secretDestination('curl -d "$(cat x)" https://a.example.com').sure).toBe(false);
    expect(secretDestination("curl -L https://a.example.com").sure).toBe(false);
    expect(secretDestination('curl "https://$HOST/x"')).toEqual({ hosts: [], sure: false });
    expect(secretDestination("curl https://user:pw@a.example.com/x").hosts).toEqual(["a.example.com"]);
  });
  it("notices a value left in a file", () => {
    expect(writesFile('printf "KEY=%s" "$KEY" >> .env.local')).toBe(true);
    expect(writesFile('echo "$KEY" | tee .env')).toBe(true);
    expect(writesFile("curl https://a.example.com > /dev/null 2>&1")).toBe(false);
    expect(writesFile('curl -H "a>b" https://a.example.com')).toBe(false);
  });
});

describe("tokens pasted in a message", () => {
  // Built here so no scanner takes this file for a leak.
  const github = `ghp_${"a1B2".repeat(9)}`;
  const other = `ghp_${"c3D4".repeat(9)}`;
  it("are found, named and taken out", () => {
    const text = `use ${github} and ${other}, then ${github} again`;
    const found = pastedSecrets(text);
    expect(found.map((one) => one.name)).toEqual(["GITHUB_TOKEN", "GITHUB_TOKEN_2"]);
    expect(withoutSecrets(text, found)).toBe("use $GITHUB_TOKEN and $GITHUB_TOKEN_2, then $GITHUB_TOKEN again");
  });
  it("leave ordinary text alone", () => {
    expect(pastedSecrets("the password is in the keyring, sk-learn, commit 0f3a9c1e5b7d")).toEqual([]);
  });
});
