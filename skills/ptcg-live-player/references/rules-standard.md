# Pokémon TCG Core Rules Reference (Nov 2026 Official Rulebook)

Distilled from `dlr_rulebook_en.pdf` (pp. 8–28). Read on demand for edge-case rulings.

## 1. Win Conditions & Simultaneous Wins
- **3 Ways to Win**: (1) Take all your Prize cards; (2) Opponent has no Pokémon left in play after a Knock Out; (3) Opponent cannot draw a card at the **beginning of their turn** (failing to draw mid-turn from a card effect does *not* lose the game—just draw as many as remain).
- **Simultaneous Win**: If both players satisfy a win condition at the same time, play a 6-prize tiebreaker game (first to take a Prize card or have fewer Prizes remaining wins). However, if one player wins in **two** ways (last Prize + empty opponent Bench) while the opponent wins in only **one** way, the two-way winner wins immediately.

## 2. Turn Structure & First-Turn Restrictions
- **Turn Flow**: (1) Draw 1 card -> (2) Main Phase actions in any order (Bench Basic Pokémon, Evolve, Attach 1 Energy/turn, Play Trainers [unlimited Items/Tools, 1 Supporter/turn, 1 Stadium/turn], Retreat once/turn, Use Abilities) -> (3) Attack (ends turn) -> (4) Pokémon Checkup.
- **Going First on Turn 1**:
  - Cannot play a **Supporter** card on Turn 1.
  - Skips the **Attack** step on Turn 1 (Items, Tools, Stadiums, Abilities, Retreats, and attaching Energy are still legal).
- **Evolution Timing**:
  - Cannot evolve a Pokémon on its first turn in play, on your first turn of the game, or twice in the same turn (unless a card effect explicitly overrides this).
  - Evolving keeps all attached cards and damage counters, and **clears all Special Conditions and attack effects** on that Pokémon.
- **Stadium Rules**:
  - Only 1 Stadium in play at a time; playing a new Stadium discards the old one.
  - Cannot play a Stadium with the same name as the Stadium currently in play.
- **Retreat Rules**:
  - Once per turn; discard Energy equal to Retreat Cost. **Asleep** or **Paralyzed** Pokémon cannot retreat.
  - Moving an Active Pokémon to the Bench (by retreat or switch) clears all Special Conditions and attack effects on it; you can still attack with the new Active Pokémon.

## 3. Attack & Damage Calculation Order
1. **Checks before damage**: Apply effects that alter/cancel the attack -> if **Confused**, flip a coin (Tails = attack fails, place 3 damage counters on self) -> make required choices -> perform required pre-costs (e.g. coin flip).
2. **Exact Damage Pipeline** (skip steps 2–5 if the attack *places damage counters* instead of doing damage, or if base damage is 0/no damage):
   1. **Base damage** printed on the attack (resolve `+`, `-`, `×` text first).
   2. **Attacker effects**: Add/modify damage from Trainers, Tools, or effects on your Active Pokémon (e.g. Binding Mochi, Black Belt's Training). Stop if damage is 0.
   3. **Weakness**: Multiply/add Active defender's Weakness to attacker's type (**do NOT apply Weakness to Benched Pokémon**).
   4. **Resistance**: Subtract Active defender's Resistance (**do NOT apply Resistance to Benched Pokémon**).
   5. **Defender effects**: Apply damage reduction/prevention on opponent's Active Pokémon (Abilities, Tools, Trainers).
   6. **Place 1 damage counter per 10 final damage** (0 or less = no counters).
- **Damage vs. Placing Damage Counters**: Placing damage counters is *not* attack damage—it bypasses Weakness, Resistance, and damage-prevention effects (including Tera Pokémon ex's Bench protection).

## 4. Pokémon Checkup & Special Conditions
- **Checkup Order** (between turns, before next player's turn starts):
  1. **Poisoned** (place 1 damage counter, or card-specified amount; new Poison replaces old).
  2. **Burned** (place 2 damage counters, then flip a coin: Heads = remove Burn; new Burn replaces old).
  3. **Asleep** (cannot attack/retreat; flip a coin: Heads = recover).
  4. **Paralyzed** (cannot attack/retreat; recovers at the end of its owner's next turn).
- Effects of Abilities/Trainers that happen between turns also resolve in Checkup (next-turn player chooses ordering relative to the Special Conditions block, though all Special Conditions resolve together as one block).
- **Mutual Exclusion**: `Asleep`, `Confused`, and `Paralyzed` rotate the card, so the newest one overwrites the previous. `Poisoned` and `Burned` use markers and can stack with any rotated condition.

## 5. Advanced Wording Rules
- **"Up to X"**: On **attacks**, "up to X" allows choosing **0 to X**. On **Trainers/Abilities**, "up to X" requires choosing **1 to X** (unless an unspecified deck/discard search allows finding 0 if none qualify, or card says "any amount"/"any number" which allows 0).
- **Pokémon Names**: `ex` is part of the name (`Miraidon` ≠ `Miraidon ex`); Trainer's name/form is part of the name (`Iono's Tadbulb` ≠ `Tadbulb`).

## 6. Modern Mechanics (Appendices 1–8)
- **Mega Evolution Pokémon ex** (2–3 Prize era, *Mega Evolution Series*):
  - Gives up **3 Prize cards** when Knocked Out.
  - **No XY-era turn-ending penalty**: follows normal evolution rules (evolves directly from its pre-evolution—e.g. `Mega Lucario ex` evolves from `Riolu`, not `Lucario`—or enters directly if Basic).
  - **Counts as `Pokémon ex`** for all search/effect cards (e.g. Cyrano).
- **Legendary Stadiums** (*Mega Evolution—Delta Reign*):
  - Composed of **2 halves** with the same name (4-card total deck limit across both halves).
  - Must play **both halves together** from hand at the same time; treated as 1 card in play, but as **2 separate cards** in deck/hand/discard/prizes (a single Stadium search only grabs 1 half).
- **Trainer's Pokémon**: Trainer prefix is part of the name (`N's Zoroark ex` only evolves from `N's Zorua`, and counts for Trainer-archetype support like `N's PP Up` / `N's Castle`).
- **ACE SPEC**: Maximum **1 total ACE SPEC** card in a 60-card deck.
- **Pokémon ex**: Gives up **2 Prize cards** when Knocked Out.
- **Tera Pokémon ex**: Gives up 2 Prizes; **prevents all attack damage** done to it while on **either player's Bench** (still vulnerable to placing damage counters).
- **Ancient / Future**: Special card labels targeted by archetype cards.
- **Lost Zone**: Out-of-play zone; cards sent there cannot be recovered.
