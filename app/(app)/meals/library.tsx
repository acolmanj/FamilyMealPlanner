"use client";

import { useEffect, useId, useOptimistic, useRef, useState, useTransition } from "react";
import { FoodIcons } from "@/components/food-icons";
import { GlutenBadge } from "@/components/gluten-badge";
import { useLang } from "@/components/lang";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { normalise, type Status } from "@/lib/gluten/gate";
import { SLOT_PREFS, type SlotPref } from "@/lib/planner/slot-pref";
import { guessProtein, guessTags, type Protein, type Starch } from "@/lib/planner/tags";
import { englishName } from "@/lib/recipes/name-en";
import { cn } from "@/lib/utils";
import { setFavourite } from "../favourites/actions";
import { useResolveImages } from "../week/resolve-images";
import { createMeal, deleteMeal, importRecipe, restoreMeal, updateMeal, type EmptiedSlot, type MealEdit } from "./actions";

export type LibraryMeal = {
  id: string;
  name: string;
  name_en: string;
  name_es: string;
  protein: Protein;
  starch: Starch | null;
  isPulse: boolean;
  hasRice: boolean;
  ingredients: string[];
  recipeIngredients: string[] | null;
  gluten: Status;
  // The household ticked "We cook this gluten-free".
  gfConfirmed: boolean;
  // Times it is planned from today on; those slots are emptied if the meal is deleted.
  plannedAhead: number;
  image: string | null;
  imageSource: string | null;
  recipeUrl: string | null;
  favourite: boolean;
  slotPref: SlotPref;
  // Planned only on Saturday or Sunday.
  weekendOnly: boolean;
  fromElPais: boolean;
  // From El País and not yet confirmed: shown as "New · check gluten".
  newIdea: boolean;
  // Never planned until checked (no ingredient list from the recipe page, or a sign of gluten).
  noPlan: boolean;
  // An El País recipe that uses stock: the stock must be gluten-free.
  gfStock: boolean;
};

const GROUPS: Protein[] = ["meat", "fish", "veg"];
// The planner's colours: meat dark red, fish blue, vegetarian green.
const GROUP_STYLE: Record<Protein, string> = {
  meat: "border-l-[#8b1a1a] bg-[#fbeeee]",
  fish: "border-l-[#1d5fb4] bg-[#edf4fd]",
  veg: "border-l-[#2e7d32] bg-[#eef7ea]",
};
const GROUP_DOT: Record<Protein, string> = { meat: "bg-[#8b1a1a]", fish: "bg-[#1d5fb4]", veg: "bg-[#2e7d32]" };

const sourceName = (src: string | null, url: string | null) =>
  src === "wikimedia" ? "Wikimedia Commons" : src === "themealdb" ? "TheMealDB" : url ? new URL(url).hostname.replace(/^www\./, "") : "";

export function Library({ meals }: { meals: LibraryMeal[] }) {
  const { t } = useLang();
  useResolveImages();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A deleted meal can be brought back for a few seconds.
  const [deleted, setDeleted] = useState<{ id: string; name: string; emptied: EmptiedSlot[] } | null>(null);
  const [, startUndo] = useTransition();
  useEffect(() => {
    if (!deleted) return;
    const id = setTimeout(() => setDeleted(null), 8000);
    return () => clearTimeout(id);
  }, [deleted]);
  const undoDelete = () => {
    if (!deleted) return;
    const { id, name, emptied } = deleted;
    setDeleted(null);
    startUndo(async () => {
      const r = await restoreMeal(id, emptied).catch(() => ({ ok: false }));
      setNotice(r.ok ? t.meals.deleteUndone(name) : t.meals.deleteUndoFailed);
    });
  };
  const q = normalise(query).trim();
  const shown = q ? meals.filter((m) => normalise(`${m.name} ${m.name_en} ${m.name_es} ${m.ingredients.join(" ")}`).includes(q)) : meals;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-[28px] leading-tight font-bold tracking-tight">{t.meals.title}</h1>
          <p className="text-sm text-muted-foreground">{t.meals.intro(meals.length)}</p>
          <p className="text-sm text-muted-foreground">{t.meals.starHelp}</p>
        </div>
        {!adding && (
          <Button onClick={() => (setAdding(true), setNotice(null))}>
            + {t.meals.add}
          </Button>
        )}
      </div>

      {notice && <p role="status" className="rounded-xl bg-primary/10 p-3 text-sm text-primary">{notice}</p>}
      {adding && (
        <AddMeal
          onDone={(name) => {
            setAdding(false);
            if (name) setNotice(t.meals.added(name));
          }}
        />
      )}

      <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.meals.search} aria-label={t.meals.search} />

      {GROUPS.map((g) => {
        const list = shown.filter((m) => m.protein === g);
        return (
          <section key={g} className="flex flex-col gap-2">
            <h2 className="flex items-center gap-2 px-1 text-xl font-semibold tracking-tight">
              <span className={cn("inline-block size-3 rounded-sm", GROUP_DOT[g])} />
              {t.protein[g]} <span className="text-sm font-normal text-muted-foreground">{list.length}</span>
            </h2>
            {list.length === 0 && <p className="text-sm text-muted-foreground">{t.meals.empty}</p>}
            {/* Room around each card for the star on its top-right corner. */}
            <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
              {list.map((m) => (
                <MealCard
                  key={m.id}
                  meal={m}
                  open={open === m.id}
                  onToggle={() => setOpen((o) => (o === m.id ? null : m.id))}
                  onDeleted={(emptied) => (setOpen(null), setNotice(null), setDeleted({ id: m.id, name: m.name, emptied }))}
                />
              ))}
            </div>
          </section>
        );
      })}

      {deleted && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-sm items-center gap-2 rounded-2xl bg-foreground/90 px-4 py-3 text-sm text-white shadow-lift backdrop-blur-xl"
        >
          <span className="min-w-0 flex-1 truncate">{t.meals.deleted(deleted.name)}</span>
          <button className="-my-2 min-h-11 shrink-0 px-2 font-semibold text-[#7ee08f]" onClick={undoDelete}>
            {t.meals.deleteUndo}
          </button>
        </div>
      )}
    </div>
  );
}

function MealCard({ meal, open, onToggle, onDeleted }: { meal: LibraryMeal; open: boolean; onToggle: () => void; onDeleted: (emptied: EmptiedSlot[]) => void }) {
  const { t } = useLang();
  const [editing, setEditing] = useState(false);
  const [starFailed, setStarFailed] = useState(false);
  // Delete asks first: the Delete button opens a short question with two answers.
  const [asking, setAsking] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, startDelete] = useTransition();
  useEffect(() => {
    if (!open) (setAsking(false), setDeleteError(null));
  }, [open]);
  const remove = () =>
    startDelete(async () => {
      setDeleteError(null);
      const r = await deleteMeal(meal.id).catch(() => ({ ok: false as const, error: t.board.didNotSave }));
      if (r.ok) onDeleted(r.emptied);
      else setDeleteError(r.error);
    });
  return (
    // The star sits on the card's top-right corner, outside the clipped card so it is not cut off.
    <div className={cn("relative", open && "sm:col-span-2")}>
      <div className={cn("flex flex-col overflow-hidden rounded-2xl border-l-4 text-sm shadow-card", GROUP_STYLE[meal.protein])}>
        <button onClick={onToggle} aria-expanded={open} className="flex min-h-16 min-w-0 flex-1 items-center gap-3 p-2.5 pr-6 text-left active:bg-black/5">
          {meal.image ? (
            <img src={meal.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-12 shrink-0 rounded-xl object-cover" />
          ) : (
            <span className="size-12 shrink-0 rounded-xl bg-white/60" />
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[15px] leading-snug font-medium break-words hyphens-auto">{meal.name}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              <FoodIcons starch={meal.starch} isPulse={meal.isPulse} hasRice={meal.hasRice} className="text-base" />
              {meal.slotPref !== "either" && (
                <span className="rounded-full bg-white/70 px-2 py-px text-[11px] font-medium text-muted-foreground">{t.meals.slotPrefs[meal.slotPref]}</span>
              )}
              {meal.weekendOnly && (
                <span className="rounded-full bg-white/70 px-2 py-px text-[11px] font-medium text-muted-foreground">{t.meals.weekendOnly}</span>
              )}
              {meal.fromElPais && <span className="rounded-full bg-white/70 px-2 py-px text-[11px] font-medium text-muted-foreground">{t.meals.fromElPais}</span>}
            </span>
          </span>
          <GlutenBadge status={meal.gluten} label={meal.newIdea && meal.gluten === "needs_check" ? t.meals.checkGluten : undefined} />
        </button>
        {starFailed && (
          <p role="alert" className="bg-destructive/10 px-3 py-1.5 text-[13px] font-medium text-destructive">
            {t.favourites.saveFailed}
          </p>
        )}
        {open && (
          <div className="flex flex-col gap-2 bg-card p-3">
            {editing ? (
              <MealForm
                initial={{
                  name_en: meal.name_en,
                  name_es: meal.name_es,
                  protein: meal.protein,
                  slot_preference: meal.slotPref,
                  weekend_only: meal.weekendOnly,
                  gf_confirmed: meal.gfConfirmed,
                  ingredients: meal.ingredients,
                }}
                gluten={meal.gluten}
                suggested={meal.recipeIngredients}
                suggestedFrom="TheMealDB"
                onSave={(edit) => updateMeal(meal.id, edit)}
                onDone={() => setEditing(false)}
              />
            ) : (
              <>
                <p className="text-muted-foreground">{t.meals.usually(t.meals.slotPrefs[meal.slotPref])}</p>
                {meal.newIdea && meal.noPlan && <p className="rounded-xl bg-warning/10 px-3 py-2 text-[#9a4f00]">{t.meals.notPlanned}</p>}
                {meal.gfStock && <p className="rounded-xl bg-warning/10 px-3 py-2 font-medium text-[#9a4f00]">{t.board.gfStock}</p>}
                <span className="font-medium">{t.meals.ingredients}</span>
                {meal.ingredients.length > 0 ? (
                  <ul className="list-disc pl-5">
                    {meal.ingredients.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted-foreground">{t.meals.noIngredients}</p>
                )}
                {meal.ingredients.length === 0 && meal.recipeIngredients && (
                  <p className="text-xs text-muted-foreground">
                    {t.meals.recipeIngredients("TheMealDB")} {meal.recipeIngredients.join(", ")}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => (setAsking(false), setEditing(true))}>
                    {t.meals.edit}
                  </Button>
                  {!asking && (
                    <Button size="sm" variant="outline" className="text-destructive" onClick={() => setAsking(true)}>
                      {t.meals.delete}
                    </Button>
                  )}
                  {meal.recipeUrl && (
                    <a href={meal.recipeUrl} target="_blank" rel="noreferrer" className="text-xs underline">
                      {t.meals.openRecipe}
                    </a>
                  )}
                  {meal.image && (
                    <span className="text-[10px] text-muted-foreground">{t.meals.photoFrom(sourceName(meal.imageSource, meal.recipeUrl))}</span>
                  )}
                </div>
                {asking && (
                  <div role="group" aria-label={t.meals.deleteTitle(meal.name)} data-delete-confirm className="flex flex-col gap-2 rounded-xl bg-destructive/10 p-3">
                    <p className="font-semibold">{t.meals.deleteTitle(meal.name)}</p>
                    <p>{t.meals.deleteHelp}</p>
                    {meal.plannedAhead > 0 && <p className="font-medium">{t.meals.deletePlanned(meal.plannedAhead)}</p>}
                    {deleteError && (
                      <p role="alert" className="text-destructive">
                        {deleteError}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" className="bg-destructive text-white hover:bg-destructive/90" disabled={deleting} onClick={remove}>
                        {deleting ? t.meals.deleting : t.meals.deleteYes}
                      </Button>
                      <Button size="sm" variant="outline" autoFocus disabled={deleting} onClick={() => setAsking(false)}>
                        {t.meals.deleteNo}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
      <StarButton id={meal.id} name={meal.name} favourite={meal.favourite} onError={setStarFailed} />
    </div>
  );
}

// The form for editing a meal and for adding one, by hand or from a recipe link.
function MealForm({
  initial,
  suggested,
  suggestedFrom,
  onSave,
  onDone,
  guessWeekend,
  gluten,
  pasteNote,
}: {
  initial: MealEdit;
  // How the meal shows for gluten right now (a meal being edited; a new one has no status yet).
  gluten?: Status;
  // A new meal: tick Weekends only for a roast, until the box is changed by hand.
  guessWeekend?: boolean;
  suggested?: string[] | null;
  suggestedFrom?: string;
  // The recipe's ingredients could not be read: a note with a link to it, above the ingredients box.
  pasteNote?: { url: string; text: string };
  onSave: (edit: MealEdit) => Promise<{ ok: boolean; error?: string }>;
  onDone: (saved: boolean, edit: MealEdit) => void;
}) {
  const { t } = useLang();
  const [f, setF] = useState({ ...initial, text: initial.ingredients.join("\n") });
  const [weekendTouched, setWeekendTouched] = useState(false);
  const isRoast = (en: string, es: string) => guessTags(en).isRoast || guessTags(es).isRoast;
  // Changing a name of a new meal re-guesses the box, unless it was ticked or unticked by hand.
  const setName = (next: { name_en: string; name_es: string }) =>
    setF({ ...f, ...next, ...(guessWeekend && !weekendTouched ? { weekend_only: isRoast(next.name_en, next.name_es) } : {}) });
  const slotLabel = useId();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const edit = (): MealEdit => ({
    name_en: f.name_en,
    name_es: f.name_es,
    protein: f.protein,
    slot_preference: f.slot_preference,
    weekend_only: f.weekend_only,
    gf_confirmed: f.gf_confirmed,
    ingredients: f.text.split("\n"),
  });
  const save = () =>
    startTransition(async () => {
      setError(null);
      const r = await onSave(edit());
      if (r.ok) onDone(true, edit());
      else setError(r.error ?? t.board.didNotSave);
    });

  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t.meals.nameEn}</span>
        <Input value={f.name_en} onChange={(e) => setName({ name_en: e.target.value, name_es: f.name_es })} lang="en" />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t.meals.nameEs}</span>
        <Input value={f.name_es} onChange={(e) => setName({ name_en: f.name_en, name_es: e.target.value })} lang="es" />
      </label>
      <span className="font-medium">{t.meals.group}</span>
      <div className="flex flex-wrap gap-1">
        {GROUPS.map((g) => (
          <button
            key={g}
            type="button"
            onClick={() => setF({ ...f, protein: g })}
            aria-pressed={f.protein === g}
            className={cn("rounded-full px-3.5 py-1.5 font-medium", f.protein === g ? "bg-primary text-primary-foreground" : "bg-muted")}
          >
            {t.protein[g]}
          </button>
        ))}
      </div>
      <span className="font-medium" id={slotLabel}>{t.meals.slotPref}</span>
      <div role="radiogroup" aria-labelledby={slotLabel} className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
        {SLOT_PREFS.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={f.slot_preference === p}
            onClick={() => setF({ ...f, slot_preference: p })}
            className={cn(
              "min-h-11 rounded-lg px-1 text-[13px] font-medium",
              f.slot_preference === p ? "bg-card text-foreground shadow-card" : "text-muted-foreground",
            )}
          >
            {t.meals.slotPrefs[p]}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t.meals.slotPrefHelp}</p>
      <label className="flex min-h-11 items-center gap-2.5">
        <input
          type="checkbox"
          checked={f.weekend_only}
          onChange={(e) => (setWeekendTouched(true), setF({ ...f, weekend_only: e.target.checked }))}
          className="size-5 shrink-0 accent-primary"
        />
        <span className="flex flex-col">
          <span className="font-medium">{t.meals.weekendOnly}</span>
          <span className="text-xs text-muted-foreground">{t.meals.weekendOnlyHelp}</span>
        </span>
      </label>
      {pasteNote && (
        <div className="flex flex-col gap-1.5 rounded-xl bg-primary/10 p-2.5">
          <p>{pasteNote.text}</p>
          <a href={pasteNote.url} target="_blank" rel="noopener noreferrer" className="self-start font-medium underline">
            {t.meals.openRecipe}
          </a>
        </div>
      )}
      <label className="flex flex-col gap-1">
        <span className="font-medium">
          {t.meals.ingredients} <span className="font-normal text-muted-foreground">{t.meals.ingredientsHelp}</span>
        </span>
        <textarea
          value={f.text}
          onChange={(e) => setF({ ...f, text: e.target.value })}
          rows={Math.min(14, Math.max(5, f.text.split("\n").length + 1))}
          placeholder={pasteNote ? t.meals.pasteHere : undefined}
          className={cn(
            "rounded-xl bg-muted px-3 py-2.5 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
            // Until something is pasted, the empty box stands out.
            pasteNote && !f.text.trim() && "ring-2 ring-primary/60",
          )}
        />
      </label>
      {suggested && suggested.length > 0 && !f.text.trim() && (
        <div className="flex flex-col gap-1 rounded-xl bg-muted p-2.5 text-xs">
          <span>
            {t.meals.recipeIngredients(suggestedFrom ?? "")} {suggested.join(", ")}
          </span>
          <Button size="sm" variant="outline" className="self-start" onClick={() => setF({ ...f, text: suggested.join("\n") })}>
            {t.meals.useThese}
          </Button>
        </div>
      )}
      <div className="flex flex-col gap-1.5 rounded-xl bg-muted p-2.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{t.meals.gluten}</span>
          {gluten && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {t.meals.gfNow}
              <GlutenBadge status={gluten} />
            </span>
          )}
        </span>
        <label className="flex min-h-11 items-center gap-2.5">
          <input
            type="checkbox"
            checked={f.gf_confirmed}
            onChange={(e) => setF({ ...f, gf_confirmed: e.target.checked })}
            className="size-5 shrink-0 accent-primary"
          />
          <span className="flex flex-col">
            <span className="font-medium">{t.meals.gfConfirm}</span>
            <span className="text-xs text-muted-foreground">{t.meals.gfConfirmHelp}</span>
          </span>
        </label>
      </div>
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={pending} onClick={save}>
          {pending ? t.meals.saving : t.meals.save}
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => onDone(false, edit())}>
          {t.meals.cancel}
        </Button>
      </div>
    </div>
  );
}

function AddMeal({ onDone }: { onDone: (name?: string) => void }) {
  const { lang, t } = useLang();
  const [mode, setMode] = useState<"link" | "hand">("link");
  const [url, setUrl] = useState("");
  const [found, setFound] = useState<{ url: string; image: string | null; initial: MealEdit; note: string | null } | null>(null);
  // Bumped on a tab switch or cancel, so a reading that lands afterwards is ignored.
  const readId = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const blank: MealEdit = { name_en: "", name_es: "", protein: "veg", slot_preference: "either", weekend_only: false, gf_confirmed: false, ingredients: [] };

  const read = () =>
    startTransition(async () => {
      const id = ++readId.current;
      setError(null);
      const r = await importRecipe(url);
      if (id !== readId.current) return;
      if (!r.ok) return setError(r.error);
      const name = r.recipe.name;
      // A Spanish name (El País) goes in the Spanish box, with a best-effort English one.
      const names = r.lang === "es" ? { name_en: name ? englishName(name) : "", name_es: name } : { name_en: lang === "en" ? name : "", name_es: lang === "es" ? name : "" };
      const missing = r.partial === "blocked" ? t.meals.blockedNote : r.partial === "no-ingredients" ? t.meals.noIngredientsNote : null;
      setFound({
        url: r.url,
        image: r.recipe.image,
        note: missing && (name ? missing : `${missing} ${t.meals.typeNameToo}`),
        initial: { ...names, protein: guessProtein(name, r.recipe.ingredients), slot_preference: "either", weekend_only: guessTags(name).isRoast, gf_confirmed: false, ingredients: r.recipe.ingredients },
      });
    });

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-card p-4 text-sm shadow-card">
      <div className="flex gap-1 self-start rounded-xl bg-muted p-1">
        {(["link", "hand"] as const).map((m) => (
          <button
            key={m}
            onClick={() => m !== mode && (readId.current++, setMode(m), setFound(null), setError(null))}
            className={cn("rounded-lg px-3.5 py-1.5 font-medium", mode === m ? "bg-card shadow-card" : "text-muted-foreground")}
          >
            {m === "link" ? t.meals.fromLink : t.meals.byHand}
          </button>
        ))}
      </div>

      {mode === "link" && !found && (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground">{t.meals.linkHelp}</p>
          <div className="flex gap-2">
            <Input
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t.meals.linkPlaceholder}
              aria-label={t.meals.link}
              onKeyDown={(e) => e.key === "Enter" && url.trim() && !pending && read()}
              maxLength={2000}
            />
            <Button disabled={pending || !url.trim()} onClick={read}>
              {pending ? t.meals.fetching : t.meals.fetch}
            </Button>
          </div>
          {error && <p className="text-destructive">{error}</p>}
          <Button size="sm" variant="ghost" className="self-start" onClick={() => (readId.current++, onDone())}>
            {t.meals.cancel}
          </Button>
        </div>
      )}

      {mode === "link" && found && (
        <>
          {found.image && <img src={found.image} alt="" referrerPolicy="no-referrer" className="h-28 w-28 rounded-xl object-cover" />}
          <MealForm
            initial={found.initial}
            guessWeekend
            pasteNote={found.note ? { url: found.url, text: found.note } : undefined}
            onSave={(edit) => createMeal({ ...edit, image: found.image, url: found.url })}
            onDone={(saved, edit) => onDone(saved ? edit.name_en || edit.name_es : undefined)}
          />
        </>
      )}

      {mode === "hand" && (
        <MealForm
          initial={blank}
          guessWeekend
          onSave={(edit) => createMeal({ ...edit, image: null, url: null })}
          onDone={(saved, edit) => onDone(saved ? edit.name_en || edit.name_es : undefined)}
        />
      )}
      <p className="text-xs text-muted-foreground">{t.meals.newMealNote}</p>
    </div>
  );
}

// The favourite star: a separate button from the row, so tapping it never opens the meal.
// It changes at once; if saving fails it goes back and says so under the row.
function StarButton({ id, name, favourite, onError }: { id: string; name: string; favourite: boolean; onError: (failed: boolean) => void }) {
  const { t } = useLang();
  const [saved, setSaved] = useState(favourite);
  const [on, setOn] = useOptimistic(saved);
  const [, start] = useTransition();
  useEffect(() => setSaved(favourite), [favourite]);
  const toggle = () =>
    start(async () => {
      const next = !on;
      onError(false);
      setOn(next);
      const r = await setFavourite(id, next).catch(() => ({ ok: false }));
      // Once the transition ends the optimistic value falls back to `saved`: unchanged on failure.
      if (r.ok) setSaved(next);
      else onError(true);
    });
  return (
    // A 44px tap area; the round star sits in its top-right corner, across the card's corner.
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={on ? t.favourites.unmarkLabel(name) : t.favourites.markLabel(name)}
      className={cn(
        "group absolute -top-1.5 -right-1.5 z-10 flex size-11 touch-manipulation items-start justify-end",
        on ? "text-[#a17400]" : "text-[#6e6e73] hover:text-foreground",
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-7 items-center justify-center rounded-full bg-card text-[18px] leading-none shadow-card ring-1 ring-black/5 transition group-active:scale-90"
      >
        {on ? "★" : "☆"}
      </span>
    </button>
  );
}
