use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Board {
    pub id: Uuid,
    pub parent_board_id: Option<Uuid>,
    pub title: String,
    pub color_theme: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ElementType {
    Note,
    Image,
    Link,
    File,
    TaskList,
    Column,
    Connector,
    NestedBoard,
    Comment,
    Table,
    Line,
    Variable,
    Curve,
    Collection,
    Record,
    Entry,
    /// Strokes drawn straight onto the canvas.
    Drawing,
    /// A sketchpad: strokes on a fixed-size page.
    Sketch,
    /// Step simulation (balancing tool).
    Simulation,
    /// Product matrix (rows × columns of measures).
    Matrix,
    /// Parameter sweep table.
    Sweep,
}

impl ElementType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Image => "image",
            Self::Link => "link",
            Self::File => "file",
            Self::TaskList => "task_list",
            Self::Column => "column",
            Self::Connector => "connector",
            Self::NestedBoard => "nested_board",
            Self::Comment => "comment",
            Self::Table => "table",
            Self::Line => "line",
            Self::Variable => "variable",
            Self::Curve => "curve",
            Self::Collection => "collection",
            Self::Record => "record",
            Self::Entry => "entry",
            Self::Drawing => "drawing",
            Self::Sketch => "sketch",
            Self::Simulation => "simulation",
            Self::Matrix => "matrix",
            Self::Sweep => "sweep",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "note" => Some(Self::Note),
            "image" => Some(Self::Image),
            "link" => Some(Self::Link),
            "file" => Some(Self::File),
            "task_list" => Some(Self::TaskList),
            "column" => Some(Self::Column),
            "connector" => Some(Self::Connector),
            "nested_board" => Some(Self::NestedBoard),
            "comment" => Some(Self::Comment),
            "table" => Some(Self::Table),
            "line" => Some(Self::Line),
            "variable" => Some(Self::Variable),
            "curve" => Some(Self::Curve),
            "collection" => Some(Self::Collection),
            "record" => Some(Self::Record),
            "entry" => Some(Self::Entry),
            "drawing" => Some(Self::Drawing),
            "sketch" => Some(Self::Sketch),
            "simulation" => Some(Self::Simulation),
            "matrix" => Some(Self::Matrix),
            "sweep" => Some(Self::Sweep),
            _ => None,
        }
    }
}

impl std::fmt::Display for ElementType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_str())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Element {
    pub id: Uuid,
    pub board_id: Uuid,
    pub element_type: ElementType,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z_index: i32,
    pub content: JsonValue,
    pub style: Option<JsonValue>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TaskListItem {
    pub id: Uuid,
    pub element_id: Uuid,
    pub text: String,
    pub is_checked: bool,
    pub order_index: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Connector {
    pub id: Uuid,
    pub board_id: Uuid,
    pub from_element_id: Uuid,
    pub to_element_id: Uuid,
    pub style: Option<JsonValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardTreeNode {
    pub board: Board,
    pub children: Vec<BoardTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ElementPositionUpdate {
    pub id: Uuid,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z_index: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchResult {
    pub entity_type: String,
    pub board_id: Uuid,
    pub element_id: Option<Uuid>,
    pub title_or_text: String,
    pub snippet: String,
}

// ---------------------------------------------------------------------------
// Wiki entries
//
// Ids in the wiki tables are stored as TEXT (lower-case hyphenated UUIDs), and
// `game_board_id` is the id of the top-level board (a direct child of Home) the
// item belongs to. Items made on Home itself belong to Home's "Shared" wiki.

/// A kind of wiki entry (Character, Recipe, Building…), scoped to one game.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EntryType {
    pub id: String,
    pub game_board_id: String,
    pub name: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub parent_type_id: Option<String>,
    /// Pack this type was installed from ("core_world", "sim", …); None for user-made types.
    pub pack: Option<String>,
    pub order_index: String,
    pub archived_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A property of an entry type.
///
/// `kind` is one of: text, long_text, number, bool, select, multi_select, date, url,
/// ref (link to other entries), formula, image.
/// `options` holds kind-specific settings as JSON, e.g. `{"choices": [...]}` for select,
/// `{"multi": true, "qty": true}` for ref.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EntryField {
    pub id: String,
    pub type_id: String,
    pub name: String,
    pub kind: String,
    pub options: JsonValue,
    pub target_type_id: Option<String>,
    pub expr: Option<String>,
    pub unit: Option<String>,
    pub order_index: String,
    pub archived_at: Option<String>,
}

/// Starting content for new entries of a type.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EntryTemplate {
    pub id: String,
    pub type_id: String,
    pub name: String,
    pub body_html: String,
    /// Default property values keyed by field id.
    pub defaults: JsonValue,
    pub order_index: String,
    pub archived_at: Option<String>,
}

/// One wiki page.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Entry {
    pub id: String,
    pub game_board_id: String,
    pub type_id: Option<String>,
    pub title: String,
    /// Stable identifier for engine export and formulas, e.g. `iron_plate`.
    pub code_name: String,
    pub aliases: Vec<String>,
    pub body_html: String,
    pub image_ref: Option<String>,
    pub icon: Option<String>,
    pub folder_id: Option<String>,
    pub pinned: bool,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub archived_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// One property value of an entry (one row per value so edits to different
/// properties on different devices merge cleanly).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EntryValue {
    pub entry_id: String,
    pub field_id: String,
    pub value: JsonValue,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EntryWithValues {
    pub entry: Entry,
    pub values: Vec<EntryValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WikiFolder {
    pub id: String,
    pub game_board_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub order_index: String,
    pub archived_at: Option<String>,
}

/// Everything that describes one game's wiki structure.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WikiSchema {
    pub game_board_id: String,
    pub types: Vec<EntryType>,
    pub fields: Vec<EntryField>,
    pub templates: Vec<EntryTemplate>,
    pub folders: Vec<WikiFolder>,
    pub installed_packs: Vec<String>,
}

/// A place that links to an entry (from the local link index).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Backlink {
    /// "element" (a note on a board) or "entry".
    pub source_kind: String,
    pub source_id: String,
    pub target_entry_id: String,
    pub snippet: String,
    /// Board the source sits on (elements) or the source entry's title (entries).
    pub context: Option<String>,
    /// For "element" sources: the board to open.
    pub board_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LinkTarget {
    pub target_entry_id: String,
    pub snippet: String,
}

/// A local (unsynced) snapshot of an entry or element.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Revision {
    pub id: String,
    pub owner_kind: String,
    pub owner_id: String,
    pub snapshot: JsonValue,
    pub device: Option<String>,
    pub created_at: String,
}

/// Something in the Archive.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ArchivedItem {
    /// "board", "element", "entry" or "entry_type".
    pub kind: String,
    pub id: String,
    pub title: String,
    pub detail: Option<String>,
    pub archived_at: String,
}

/// Info about a type pack that can be installed into a game's wiki.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TypePackInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub default_on: bool,
    pub type_count: usize,
}
