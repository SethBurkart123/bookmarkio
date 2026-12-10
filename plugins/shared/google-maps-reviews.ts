import type { Page } from "playwright-core";

const cards = "div.jftiEf[data-review-id]";

/** Read only data inside each review card, so photos stay attached to the review that owns them. */
export function readReviewCards(selector: string) {
  return Array.from(document.querySelectorAll(selector), card => {
    const text = (selector: string) => card.querySelector(selector)?.textContent?.trim() || undefined;
    const rating = card.querySelector(".kvMYJc")?.getAttribute("aria-label")?.match(/\b[1-5]\b/)?.[0];
    return {
      id: card.getAttribute("data-review-id")!,
      author: text(".d4r55"),
      avatar: card.querySelector<HTMLImageElement>("img.NBa7we")?.src,
      date: text(".rsqaWe"),
      text: text(".wiI7pd:not(.CDe7pd .wiI7pd)"),
      rating: rating ? Number(rating) : undefined,
      reply: text(".CDe7pd .wiI7pd"),
      photos: Array.from(card.querySelectorAll<HTMLElement>("button.Tya61d"), photo =>
        photo.style.backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1]).filter((url): url is string => !!url),
    };
  });
}

export async function connectedReviews(page: Page) {
  const reviews = new Map<string, ReturnType<typeof readReviewCards>[number]>();
  try {
    await page.getByRole("tab", { name: /^Reviews\b/i }).click({ timeout: 4_000 });
    const list = page.locator(cards);
    await list.first().waitFor({ timeout: 4_000 });
    // Maps returns the next page when the last review enters view.
    while (reviews.size < 40) {
      await page.locator(`${cards} button.w8nwRe[aria-expanded="false"]`).evaluateAll(buttons =>
        buttons.forEach(button => (button as HTMLElement).click()));
      const batch = await page.evaluate(readReviewCards, cards);
      const before = reviews.size;
      for (const review of batch) if (review.author) reviews.set(review.id, review);
      if (reviews.size === before || reviews.size >= 40) break;
      await list.last().scrollIntoViewIfNeeded({ timeout: 2_000 });
      await page.waitForFunction(({ cards, last }) => Array.from(document.querySelectorAll(cards)).at(-1)?.getAttribute("data-review-id") !== last,
        { cards, last: batch.at(-1)?.id }, { timeout: 2_000 });
    }
  } catch {}
  return [...reviews.values()];
}
