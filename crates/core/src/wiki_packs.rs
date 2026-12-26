//! Built-in entry-type packs.
//!
//! Each pack is a list of types written in a small text format so the catalogue stays
//! readable. A field is `"Name:kind"` or `"Name:kind:spec"`:
//!
//! - `number:spec`        — spec is the unit (`MW`, `/min`, `s`…)
//! - `select:a|b|c`       — single choice; `multi_select:a|b|c` for several
//! - `ref:spec`           — link to entries; spec is `[*][#]target_key`
//!   (`*` = several, `#` = with quantities, target_key = a type key, empty = any type)
//! - `formula:expr`       — calculated; field names are referenced as snake_case
//! - `text`, `long_text`, `bool`, `date`, `url`, `image`, `checklist`
//!
//! Subtypes become child types (with `parent_type_id`) that inherit the parent's fields.

pub struct PackType {
    pub key: &'static str,
    pub name: &'static str,
    pub icon: &'static str,
    pub color: &'static str,
    pub subtypes: &'static [&'static str],
    pub fields: &'static [&'static str],
}

pub struct Pack {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub default_on: bool,
    pub types: &'static [PackType],
}

macro_rules! t {
    ($key:expr, $name:expr, $icon:expr, $color:expr, [$($sub:expr),* $(,)?], [$($f:expr),* $(,)?]) => {
        PackType { key: $key, name: $name, icon: $icon, color: $color, subtypes: &[$($sub),*], fields: &[$($f),*] }
    };
}

pub static PACKS: &[Pack] = &[
    Pack {
        id: "core_world",
        name: "World and story",
        description: "Characters, places, factions, history and lore.",
        default_on: true,
        types: &[
            t!("character", "Character", "user", "#e07a5f",
               ["Player character", "NPC", "Companion", "Boss", "Villain", "Deity"],
               ["Role:text", "Species:ref:species", "Faction:ref:*faction", "Home:ref:location",
                "Age:number:years", "Status:select:Alive|Dead|Unknown", "Relationships:ref:*character",
                "Voice / actor:text", "Portrait:image"]),
            t!("species", "Species / Race", "dna", "#81b29a", ["Playable", "Non-playable"],
               ["Traits:long_text", "Lifespan:number:years", "Homeland:ref:location", "Abilities:ref:*ability"]),
            t!("creature", "Creature / Enemy", "skull", "#c44536", ["Minion", "Elite", "Boss", "Wildlife"],
               ["HP:number", "Damage:number", "Speed:number:m/s", "Level:number",
                "XP:formula:hp * 0.5 + damage * 2", "Drops:ref:*#item", "Habitat:ref:*location",
                "Behaviour:long_text", "Weaknesses:text", "Spawn level:number"]),
            t!("location", "Location", "map-pin", "#3d85c6",
               ["World", "Region", "City", "Dungeon", "Building", "Room", "Planet"],
               ["Parent location:ref:location", "Climate / biome:text", "Population:number",
                "Level range:text", "Connected locations:ref:*location", "Map image:image"]),
            t!("faction", "Faction / Organization", "flag", "#9b5de5",
               ["Kingdom", "Guild", "Company", "Religion", "Gang", "Military"],
               ["Leader:ref:character", "Headquarters:ref:location", "Allies:ref:*faction",
                "Enemies:ref:*faction", "Goals:long_text", "Ranks:long_text"]),
            t!("culture", "Culture", "users", "#f2a541", [],
               ["Customs:long_text", "Values:long_text", "Language:ref:language", "Cuisine:text", "Clothing:text"]),
            t!("religion", "Religion / Belief", "sun", "#f6bd60", [],
               ["Deities:ref:*character", "Tenets:long_text", "Rituals:long_text", "Holy places:ref:*location"]),
            t!("language", "Language", "languages", "#4ea8de", [],
               ["Script:text", "Sound:text", "Sample phrases:long_text"]),
            t!("event", "Event / History", "calendar", "#b56576",
               ["Battle", "Founding", "Disaster", "Birth / Death"],
               ["Date:text", "Era:text", "Participants:ref:*", "Location:ref:location", "Outcome:long_text",
                "Consequences:long_text"]),
            t!("lore", "Lore document", "scroll-text", "#a98467",
               ["Book", "Letter", "Legend", "Prophecy", "Journal"],
               ["Author:ref:character", "In-world date:text", "Where found:ref:location", "Full text:long_text"]),
            t!("magic_system", "Magic / Tech system", "sparkles", "#7b2cbf", [],
               ["Source:text", "Rules:long_text", "Costs:text", "Limits:text", "Users:ref:*"]),
        ],
    },
    Pack {
        id: "core_gameplay",
        name: "Gameplay",
        description: "Items, abilities, quests, levels, mechanics and more.",
        default_on: true,
        types: &[
            t!("item", "Item", "package", "#e9c46a",
               ["Weapon", "Armour", "Consumable", "Key item", "Material", "Currency", "Cosmetic"],
               ["Rarity:select:Common|Uncommon|Rare|Epic|Legendary", "Value:number", "Weight:number:kg",
                "Stats:long_text", "Stack size:number", "Recipe:ref:*#item", "Sources:ref:*"]),
            t!("ability", "Ability / Skill / Spell", "zap", "#00b4d8", ["Active", "Passive", "Ultimate"],
               ["Cost:number", "Cooldown:number:s", "Base damage:number", "Damage:formula:base_damage",
                "Range:number:m", "Unlock level:number", "User:ref:*"]),
            t!("status_effect", "Status effect", "activity", "#ef476f", ["Buff", "Debuff", "Crowd control"],
               ["Duration:number:s", "Stacking:select:None|Refresh|Stack", "Effect:long_text", "Applied by:ref:*"]),
            t!("quest", "Quest / Mission", "scroll", "#ffb703", ["Main", "Side", "Daily", "Hidden"],
               ["Giver:ref:character", "Location:ref:location", "Objectives:checklist", "Rewards:ref:*#item",
                "Prerequisites:ref:*quest", "Status:select:Idea|Written|Implemented|Tested"]),
            t!("level", "Level / Stage", "layers", "#2a9d8f", ["Tutorial", "Hub", "Boss arena"],
               ["Biome:text", "Difficulty:select:Easy|Normal|Hard|Extreme", "Enemies:ref:*creature",
                "Items:ref:*item", "Target play time:number:min", "Music:ref:asset"]),
            t!("mechanic", "Mechanic / System", "cog", "#6c757d",
               ["Core loop", "Progression", "Economy", "Combat", "Movement"],
               ["Design pillar:ref:*pillar", "Rules:long_text", "Variables used:text",
                "Status:select:Idea|Prototype|In game|Cut"]),
            t!("dialogue", "Dialogue / Scene", "message-circle", "#90be6d", ["Cutscene", "Conversation", "Barks"],
               ["Speakers:ref:*character", "Location:ref:location", "Trigger:text", "Branches:long_text",
                "Script:long_text"]),
            t!("shop", "Shop / Vendor", "store", "#f4a261", [],
               ["Owner:ref:character", "Location:ref:location", "Stock:ref:*#item", "Price multiplier:number"]),
            t!("vehicle", "Vehicle / Mount", "car", "#577590", [],
               ["Speed:number:m/s", "Capacity:number", "Fuel:ref:resource", "Unlocked by:ref:*"]),
            t!("achievement", "Achievement", "trophy", "#ffd166", [],
               ["Condition:long_text", "Reward:text", "Hidden:bool", "Rarity:select:Common|Rare|Very rare"]),
        ],
    },
    Pack {
        id: "core_production",
        name: "Production",
        description: "Features, pillars, assets, references and playtests for running the project.",
        default_on: true,
        types: &[
            t!("feature", "Feature / Idea", "lightbulb", "#ffbe0b", [],
               ["Pitch:long_text", "Priority:select:Must|Should|Could|Won't", "Effort:select:S|M|L|XL",
                "Status:select:Idea|Planned|In progress|Done|Cut", "Assignee:text", "Related:ref:*"]),
            t!("pillar", "Design pillar", "landmark", "#8338ec", [],
               ["Statement:text", "Why:long_text", "Anti-goals:long_text"]),
            t!("asset", "Asset", "image", "#3a86ff", ["Art", "Audio", "Music", "Model", "Animation", "VFX"],
               ["Status:select:Needed|Placeholder|WIP|Final", "Artist / source:text", "Assignee:text",
                "File link:url", "Used by:ref:*"]),
            t!("reference", "Reference / Inspiration", "bookmark", "#fb5607", ["Game", "Film", "Book", "Art"],
               ["Link:url", "What to take from it:long_text", "Screenshots:image"]),
            t!("playtest", "Playtest note", "clipboard-check", "#06d6a0", [],
               ["Date:date", "Build:text", "Tester:text", "Findings:long_text", "Follow-ups:ref:*feature"]),
            t!("note", "Note", "sticky-note", "#adb5bd", [], []),
        ],
    },
    Pack {
        id: "sim",
        name: "Simulation and automation",
        description: "Resources, recipes, machines, logistics, power and research for factory and sim games.",
        default_on: true,
        types: &[
            t!("resource", "Resource / Material", "box", "#d4a373",
               ["Raw", "Intermediate", "Component", "Final product", "Fluid", "Gas"],
               ["Tier:number", "Stack size:number", "Sink value:number", "Energy value:number:MJ",
                "Sources:ref:*", "Used in:ref:*recipe"]),
            t!("recipe", "Recipe", "flask-conical", "#e76f51", ["Standard", "Alternate", "Byproduct"],
               ["Inputs:ref:*#resource", "Outputs:ref:*#resource", "Craft time:number:s",
                "Made in:ref:building", "Unlocked by:ref:research",
                "Cycles per minute:formula:60 / craft_time"]),
            t!("building", "Building / Machine", "factory", "#457b9d",
               ["Extractor", "Production", "Logistics", "Power", "Storage", "Utility"],
               ["Base power:number:MW", "Clock speed:number:%",
                "Power use:formula:base_power * (clock_speed / 100) ^ 1.6",
                "Width:number:m", "Length:number:m", "Height:number:m", "Build cost:ref:*#resource",
                "Recipes:ref:*recipe", "Tier:number", "Unlocked by:ref:research",
                "Input ports:number", "Output ports:number"]),
            t!("logistics", "Logistics", "move-right", "#8d99ae",
               ["Belt", "Pipe", "Train", "Drone", "Truck", "Elevator"],
               ["Throughput:number:/min", "Tier:number", "Cost per length:ref:*#resource", "Power use:number:MW"]),
            t!("power_source", "Power source", "plug-zap", "#ffd60a", ["Fuel", "Renewable", "Nuclear"],
               ["Output:number:MW", "Fuel:ref:resource", "Burn rate:number:/min",
                "Fuel per MW:formula:burn_rate / output", "Byproducts:ref:*#resource"]),
            t!("resource_node", "Resource node / Deposit", "mountain", "#a68a64",
               ["Impure", "Normal", "Pure", "Infinite", "Finite"],
               ["Resource:ref:resource", "Purity multiplier:number", "Base rate:number:/min",
                "Extraction rate:formula:base_rate * purity_multiplier", "Biome:ref:biome", "Location:ref:location"]),
            t!("research", "Research / Tech / Milestone", "flask-round", "#5e60ce",
               ["Milestone", "Research", "Upgrade"],
               ["Tier:number", "Cost:ref:*#resource", "Time:number:s", "Prerequisites:ref:*research",
                "Unlocks:ref:*"]),
            t!("tier", "Tier / Phase", "signal", "#48bfe3", [],
               ["Order:number", "Goal:long_text", "Unlock requirements:ref:*#resource",
                "Target play time:number:h"]),
            t!("production_chain", "Production chain", "workflow", "#ff7b00", [],
               ["Target product:ref:resource", "Target rate:number:/min", "Machines needed:long_text",
                "Power draw:number:MW", "Raw resources:ref:*#resource"]),
            t!("biome", "Biome / Region", "trees", "#52b788", [],
               ["Resources:ref:*resource", "Hazards:ref:*hazard", "Creatures:ref:*creature",
                "Difficulty:select:Easy|Normal|Hard|Extreme", "Map image:image"]),
            t!("hazard", "Hazard / Pollution", "triangle-alert", "#d00000",
               ["Gas", "Radiation", "Heat", "Creature attack"],
               ["Source:ref:*", "Damage per second:number", "Radius:number:m", "Counters:ref:*"]),
            t!("sim_vehicle", "Vehicle / Transport", "truck", "#4a4e69", [],
               ["Speed:number:km/h", "Capacity:number", "Fuel:ref:resource", "Unlocked by:ref:research"]),
            t!("economy", "Economy entry", "coins", "#ffb703", ["Market", "Sink", "Trade route"],
               ["Base price:number", "Multiplier:number", "Price:formula:base_price * multiplier",
                "Demand curve:text"]),
        ],
    },
    Pack {
        id: "fantasy_rpg",
        name: "Fantasy RPG",
        description: "Classes, dungeons, artifacts, pantheons and spell schools.",
        default_on: false,
        types: &[
            t!("rpg_class", "Class", "swords", "#9d0208", [],
               ["Role:select:Tank|Damage|Support|Hybrid", "Primary stat:text", "Abilities:ref:*ability",
                "Starting items:ref:*#item"]),
            t!("dungeon", "Dungeon", "castle", "#370617", [],
               ["Level range:text", "Boss:ref:creature", "Enemies:ref:*creature", "Loot:ref:*#item",
                "Location:ref:location"]),
            t!("artifact", "Artifact", "gem", "#f48c06", [],
               ["Power:long_text", "Origin:long_text", "Holder:ref:character", "Curse:text"]),
            t!("pantheon", "Pantheon", "crown", "#ffba08", [], ["Deities:ref:*character", "Mythology:long_text"]),
            t!("spell_school", "Spell school", "wand", "#6a00f4", [], ["Element:text", "Spells:ref:*ability"]),
        ],
    },
    Pack {
        id: "scifi",
        name: "Sci-fi",
        description: "Planets, star systems, ships, corporations, technology and AIs.",
        default_on: false,
        types: &[
            t!("planet", "Planet", "globe", "#0077b6", [],
               ["System:ref:star_system", "Gravity:number:g", "Atmosphere:text", "Population:number"]),
            t!("star_system", "Star system", "orbit", "#03045e", [], ["Star type:text", "Planets:ref:*planet"]),
            t!("ship", "Ship", "rocket", "#00b4d8", ["Fighter", "Freighter", "Capital", "Station"],
               ["Class:text", "Crew:number", "Speed:number", "Hull:number", "Shields:number",
                "Weapons:ref:*#item", "Owner:ref:faction"]),
            t!("corporation", "Corporation", "building-2", "#495057", [],
               ["CEO:ref:character", "HQ:ref:location", "Products:ref:*", "Market share:number:%"]),
            t!("technology", "Technology", "cpu", "#4cc9f0", [], ["Tech level:number", "Effects:long_text"]),
            t!("ai", "AI", "bot", "#7209b7", [], ["Purpose:text", "Alignment:text", "Host:ref:*"]),
        ],
    },
    Pack {
        id: "horror",
        name: "Horror",
        description: "Entities, hauntings, clues and sanity events.",
        default_on: false,
        types: &[
            t!("entity", "Entity", "ghost", "#212529", [],
               ["Threat level:number", "Rules:long_text", "Weaknesses:text", "Appears in:ref:*location"]),
            t!("haunting", "Haunting", "house", "#343a40", [],
               ["Location:ref:location", "Entity:ref:entity", "Signs:long_text"]),
            t!("clue", "Clue", "search", "#6c757d", [],
               ["Found at:ref:location", "Points to:ref:*", "Red herring:bool"]),
            t!("sanity_event", "Sanity event", "brain", "#9d0208", [],
               ["Trigger:text", "Sanity loss:number", "Effect:long_text"]),
        ],
    },
    Pack {
        id: "strategy",
        name: "Strategy / 4X",
        description: "Units, buildings, tech-tree nodes, resources, civilizations and policies.",
        default_on: false,
        types: &[
            t!("unit", "Unit", "shield", "#bc4749", ["Infantry", "Ranged", "Cavalry", "Siege", "Naval", "Air"],
               ["Attack:number", "Defense:number", "HP:number", "Move:number", "Cost:ref:*#resource",
                "Upkeep:ref:*#resource", "Requires:ref:*tech_node"]),
            t!("strat_building", "Building", "building", "#6a994e", [],
               ["Cost:ref:*#resource", "Build time:number:turns", "Yields:ref:*#resource",
                "Requires:ref:*tech_node"]),
            t!("tech_node", "Tech-tree node", "git-branch", "#386641", [],
               ["Era:text", "Cost:number", "Prerequisites:ref:*tech_node", "Unlocks:ref:*"]),
            t!("strat_resource", "Resource", "wheat", "#a7c957", ["Strategic", "Luxury", "Bonus"],
               ["Yield:number", "Where found:ref:*"]),
            t!("civilization", "Civilization", "flag-triangle-right", "#f2e8cf", [],
               ["Leader:ref:character", "Unique unit:ref:unit", "Bonus:long_text"]),
            t!("policy", "Policy", "scale", "#7f5539", [],
               ["Category:text", "Effect:long_text", "Cost:number"]),
        ],
    },
    Pack {
        id: "card_game",
        name: "Card game / deckbuilder",
        description: "Cards, keywords, deck archetypes and relics.",
        default_on: false,
        types: &[
            t!("card", "Card", "square-stack", "#e63946", ["Attack", "Skill", "Power", "Creature", "Spell"],
               ["Cost:number", "Attack:number", "Health:number",
                "Rarity:select:Starter|Common|Uncommon|Rare|Legendary", "Keywords:ref:*keyword",
                "Rules text:long_text", "Upgraded:ref:card", "Art:image"]),
            t!("keyword", "Keyword", "tag", "#1d3557", [], ["Reminder text:long_text"]),
            t!("archetype", "Deck archetype", "library", "#457b9d", [],
               ["Core cards:ref:*card", "Win condition:long_text"]),
            t!("relic", "Relic", "gem", "#f1faee", [],
               ["Rarity:select:Common|Uncommon|Rare|Boss|Shop", "Effect:long_text"]),
        ],
    },
    Pack {
        id: "platformer",
        name: "Platformer / action",
        description: "Power-ups, hazards, checkpoints, secrets and move sets.",
        default_on: false,
        types: &[
            t!("power_up", "Power-up", "star", "#ffd23f", [], ["Effect:long_text", "Duration:number:s"]),
            t!("plat_hazard", "Hazard", "flame", "#ee4266", [], ["Damage:number", "Behaviour:long_text"]),
            t!("checkpoint", "Checkpoint", "flag", "#3bceac", [], ["Level:ref:level", "Order:number"]),
            t!("secret", "Secret", "eye-off", "#540d6e", [], ["Level:ref:level", "How to find:long_text", "Reward:text"]),
            t!("move", "Move set", "footprints", "#0ead69", [],
               ["Input:text", "Frames:number", "Damage:number", "Unlocked by:ref:*"]),
        ],
    },
    Pack {
        id: "narrative",
        name: "Narrative / visual novel",
        description: "Routes, endings, choices, flags and chapters.",
        default_on: false,
        types: &[
            t!("route", "Route", "route", "#ff70a6", [], ["Love interest:ref:character", "Endings:ref:*ending"]),
            t!("ending", "Ending", "flag-off", "#ff9770", ["Good", "Bad", "True", "Secret"],
               ["Requirements:long_text", "Flags needed:ref:*flag"]),
            t!("choice", "Choice", "split", "#ffd670", [],
               ["Scene:ref:dialogue", "Options:long_text", "Sets flags:ref:*flag"]),
            t!("flag", "Flag", "toggle-left", "#e9ff70", [], ["Default:bool", "Set by:ref:*"]),
            t!("chapter", "Chapter", "book-open", "#70d6ff", [],
               ["Number:number", "Scenes:ref:*dialogue", "Summary:long_text"]),
        ],
    },
    Pack {
        id: "survival",
        name: "Survival / crafting",
        description: "Recipes, resource nodes, biomes and tool tiers.",
        default_on: false,
        types: &[
            t!("craft_recipe", "Crafting recipe", "hammer", "#bb3e03", [],
               ["Ingredients:ref:*#item", "Result:ref:#item", "Station:ref:item", "Time:number:s"]),
            t!("gather_node", "Resource node", "pickaxe", "#94d2bd", [],
               ["Drops:ref:*#item", "Tool needed:ref:tool_tier", "Respawn:number:s"]),
            t!("survival_biome", "Biome", "tent-tree", "#0a9396", [],
               ["Temperature:text", "Resources:ref:*gather_node", "Creatures:ref:*creature"]),
            t!("tool_tier", "Tool tier", "wrench", "#ee9b00", [], ["Order:number", "Material:ref:item"]),
        ],
    },
    Pack {
        id: "live_service",
        name: "Multiplayer / live service",
        description: "Game modes, seasons, battle pass tiers, map rotations and cosmetic sets.",
        default_on: false,
        types: &[
            t!("game_mode", "Game mode", "gamepad-2", "#ef233c", [],
               ["Players:text", "Win condition:long_text", "Maps:ref:*level"]),
            t!("season", "Season", "calendar-range", "#2b2d42", [],
               ["Start:date", "End:date", "Theme:text", "Battle pass:ref:*bp_tier"]),
            t!("bp_tier", "Battle pass tier", "ticket", "#8d99ae", [],
               ["Level:number", "Free reward:ref:item", "Premium reward:ref:item"]),
            t!("map_rotation", "Map rotation", "repeat", "#d90429", [], ["Maps:ref:*level", "Modes:ref:*game_mode"]),
            t!("cosmetic_set", "Cosmetic set", "shirt", "#edf2f4", [],
               ["Items:ref:*item", "Price:number", "Season:ref:season"]),
        ],
    },
    Pack {
        id: "ttrpg",
        name: "Tabletop RPG",
        description: "5e stat blocks and character sheets, Call of Cthulhu investigators, sessions and house rules.",
        default_on: false,
        types: &[
            t!("stat_block_5e", "5e stat block", "skull", "#780000", [],
               ["CR:number", "AC:number", "HP:number", "Speed:text", "STR:number", "DEX:number", "CON:number",
                "INT:number", "WIS:number", "CHA:number",
                "Proficiency bonus:formula:2 + max(0, floor((cr - 1) / 4))",
                "XP:number", "Actions:long_text", "Legendary actions:long_text"]),
            t!("sheet_5e", "5e character sheet", "contact", "#c1121f", [],
               ["Class:text", "Level:number", "STR:number", "DEX:number", "CON:number", "INT:number",
                "WIS:number", "CHA:number", "Proficiency bonus:formula:2 + floor((level - 1) / 4)",
                "HP:number", "AC:number", "Inventory:ref:*#item"]),
            t!("coc_investigator", "Call of Cthulhu investigator", "search", "#003049", [],
               ["Occupation:text", "STR:number", "CON:number", "SIZ:number", "DEX:number", "APP:number",
                "INT:number", "POW:number", "EDU:number", "HP:formula:floor((con + siz) / 10)",
                "Sanity:formula:pow", "Magic points:formula:floor(pow / 5)"]),
            t!("session", "Session", "dice-5", "#669bbc", [],
               ["Date:date", "Players:text", "Recap:long_text", "Deaths:ref:*character"]),
            t!("house_rule", "House rule", "gavel", "#fdf0d5", [], ["Rule:long_text", "Replaces:text"]),
        ],
    },
];

pub fn find_pack(id: &str) -> Option<&'static Pack> {
    PACKS.iter().find(|p| p.id == id)
}

/// A parsed field spec.
#[derive(Debug, Clone, PartialEq)]
pub struct FieldSpec {
    pub name: String,
    pub kind: String,
    pub options: serde_json::Value,
    pub target_key: Option<String>,
    pub expr: Option<String>,
    pub unit: Option<String>,
}

pub fn parse_field(spec: &str) -> FieldSpec {
    let mut parts = spec.splitn(3, ':');
    let name = parts.next().unwrap_or("").trim().to_string();
    let kind = parts.next().unwrap_or("text").trim().to_string();
    let extra = parts.next().map(|s| s.trim().to_string());
    let mut f = FieldSpec {
        name,
        kind: kind.clone(),
        options: serde_json::json!({}),
        target_key: None,
        expr: None,
        unit: None,
    };
    match kind.as_str() {
        "number" => f.unit = extra.filter(|s| !s.is_empty()),
        "select" | "multi_select" => {
            let choices: Vec<String> = extra
                .unwrap_or_default()
                .split('|')
                .map(|c| c.trim().to_string())
                .filter(|c| !c.is_empty())
                .collect();
            f.options = serde_json::json!({ "choices": choices });
        }
        "ref" => {
            let raw = extra.unwrap_or_default();
            let multi = raw.contains('*');
            let qty = raw.contains('#');
            let key: String = raw.chars().filter(|c| *c != '*' && *c != '#').collect();
            f.options = serde_json::json!({ "multi": multi, "qty": qty });
            if !key.is_empty() {
                f.target_key = Some(key);
            }
        }
        "formula" => f.expr = extra,
        _ => {}
    }
    f
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_specs() {
        let f = parse_field("Inputs:ref:*#resource");
        assert_eq!(f.kind, "ref");
        assert_eq!(f.target_key.as_deref(), Some("resource"));
        assert_eq!(f.options["multi"], true);
        assert_eq!(f.options["qty"], true);

        let f = parse_field("Power use:formula:base_power * (clock_speed / 100) ^ 1.6");
        assert_eq!(f.expr.as_deref(), Some("base_power * (clock_speed / 100) ^ 1.6"));

        let f = parse_field("Status:select:Alive|Dead|Unknown");
        assert_eq!(f.options["choices"][1], "Dead");

        let f = parse_field("Base power:number:MW");
        assert_eq!(f.unit.as_deref(), Some("MW"));
    }

    #[test]
    fn every_ref_target_exists_somewhere() {
        let keys: Vec<&str> = PACKS.iter().flat_map(|p| p.types.iter().map(|t| t.key)).collect();
        for p in PACKS {
            for t in p.types {
                for f in t.fields {
                    if let Some(k) = parse_field(f).target_key {
                        assert!(keys.contains(&k.as_str()), "{}.{}: unknown target {}", t.key, f, k);
                    }
                }
            }
        }
        // keys are unique across packs
        let mut sorted = keys.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), keys.len(), "duplicate type keys");
    }
}
