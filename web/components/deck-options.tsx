import { Link } from "@tanstack/react-router";
import type { SavedDeck } from "../lib/deck.js";

/**
 * デッキの選択肢。自分のデッキと、AI に握らせるデッキ（仕様 7.3 節）を選ぶ欄が使う。
 * `learned` は、選んだ AI が学習で握っていたデッキの数で、AI に握らせる欄だけが渡す。
 */
export function DeckOptions({
  saved,
  learned = 0,
}: {
  saved: readonly SavedDeck[];
  learned?: number;
}) {
  return (
    <>
      {learned > 0 && (
        <optgroup label="この AI が学習で使ったデッキ">
          {Array.from({ length: learned }, (_, rank) => (
            <option key={rank} value={`learned:${rank}`}>
              学習のデッキ {rank + 1} 位
            </option>
          ))}
        </optgroup>
      )}
      {saved.length > 0 && (
        <optgroup label="保存したデッキ">
          {saved.map((deck) => (
            <option key={deck.deckId} value={`saved:${deck.deckId}`}>
              {savedDeckLabel(deck)}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="用意されたデッキ">
        <option value="sample">サンプルデッキ</option>
      </optgroup>
    </>
  );
}

export function UnplayableNote({ deck }: { deck: SavedDeck }) {
  return (
    <>
      このデッキは規則を通りません（{deck.errors.join("、")}）。{" "}
      <Link to="/decks/$deckId" params={{ deckId: deck.deckId }}>
        デッキを直す
      </Link>
    </>
  );
}

function savedDeckLabel(deck: SavedDeck): string {
  return deck.errors.length === 0 ? deck.name : `${deck.name}（規則を通りません）`;
}
