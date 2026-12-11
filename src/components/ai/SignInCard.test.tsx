import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SignInCard } from "./SignInCard";

vi.mock("../../state/languageStore", () => ({
  useT: () => (key: string) => key,
}));

const RAW =
  "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again";

describe("sign-in card", () => {
  it("offers to sign in and continue, a retry, and keeps the CLI's own words under Detail", () => {
    const markup = renderToStaticMarkup(
      <SignInCard target={{ provider: "claude", accountId: null }} raw={RAW} onRetry={vi.fn()} />,
    );
    expect(markup).toContain("signInCard.title");
    expect(markup).toContain("signInCard.signInAndContinue");
    expect(markup).toContain("signInCard.retry");
    expect(markup).toContain("reached its time limit");
  });

  it("only signs in when the question cannot be asked again from here", () => {
    const markup = renderToStaticMarkup(<SignInCard target={{ provider: "claude", accountId: null }} raw={RAW} />);
    expect(markup).toContain("signInCard.signIn<");
    expect(markup).not.toContain("signInCard.retry");
    expect(markup).toContain("signInCard.bodyNoRetry");
  });

  it("offers another account only when there is one to move to", () => {
    const markup = renderToStaticMarkup(
      <SignInCard target={{ provider: "claude", accountId: null, onUseAccount: vi.fn() }} raw={RAW} onRetry={vi.fn()} />,
    );
    // No added accounts: the system account is the only one, and it is the one that failed.
    expect(markup).not.toContain("signInCard.otherAccount");
  });
});
