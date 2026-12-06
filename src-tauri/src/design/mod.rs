//! «Diseño»: UI/UX design inside CodeFlow, driven by AI. A design is a tree of nodes rendered as
//! real HTML (flex, grid, tokens as CSS variables) — the same tree the canvas draws, the prototype
//! plays, the accessibility review measures and the export turns into React. Models (any provider,
//! through `AiTask::Design`) and agents in the repository and workspace chats (through the MCP tools
//! in [`tools`]) change it only by proposing operations a person reviews.

pub mod a11y;
pub mod compare;
#[cfg(test)]
mod bench;
pub mod ai;
pub mod composition;
pub mod doc;
pub mod export;
pub mod figma;
pub mod fonts;
pub mod image;
pub mod mention;
pub mod store;
pub mod token_files;
pub mod tokens;
pub mod tools;

pub fn migrate(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    store::migrate(conn)
}
