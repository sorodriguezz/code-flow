//! «Mensajería», for the window: the saved connections to brokers and what each holds. The
//! brokers are spoken to in [`crate::messaging`].
//!
//! A connection's password never crosses to the window: it is written to the keychain
//! (`messaging_set_secret`) and read here by whatever connects. A model reaches these through
//! `app_call` only on a connection of its run's workspace that the person opened to models, and
//! publishes or empties only where that switch says write — with the person's yes each time
//! (`app_gateway::admit`). It can neither save a connection nor set a password: changing where a
//! connection points while its password stays would send that password wherever the model said.

use tauri::State;

use crate::db::Db;
use crate::messaging::kafka_groups::ConsumerGroups;
use crate::messaging::{self, store, Channel, Connection, From, Group, Message, Outgoing, Overview, Published};

fn say(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// A saved connection and its password, to connect with.
fn opened(db: &State<'_, Db>, connection_id: &str) -> Result<(Connection, String), String> {
    let connection = {
        let conn = db.0.lock().map_err(say)?;
        store::get(&conn, connection_id).map_err(say)?.ok_or("That connection no longer exists")?
    };
    let secret = crate::secrets::get_secret(&messaging::secret_key(connection_id))?.unwrap_or_default();
    Ok((connection, secret))
}

#[tauri::command]
pub fn messaging_list_connections(db: State<'_, Db>, workspace_id: String) -> Result<Vec<Connection>, String> {
    let conn = db.0.lock().map_err(say)?;
    store::list(&conn, &workspace_id).map_err(say)
}

/// Saves a connection — a new one when it brings no id. Its password is set apart
/// (`messaging_set_secret`), so the row never holds one.
#[tauri::command]
pub fn messaging_save_connection(db: State<'_, Db>, mut connection: Connection) -> Result<Connection, String> {
    if connection.name.trim().is_empty() {
        return Err("Give the connection a name".to_string());
    }
    if connection.id.trim().is_empty() {
        connection.id = uuid::Uuid::new_v4().to_string();
    }
    let conn = db.0.lock().map_err(say)?;
    store::save(&conn, &connection).map_err(say)
}

#[tauri::command]
pub fn messaging_delete_connection(db: State<'_, Db>, connection_id: String) -> Result<(), String> {
    {
        let conn = db.0.lock().map_err(say)?;
        store::delete(&conn, &connection_id).map_err(say)?;
    }
    let _ = crate::secrets::delete_secret(&messaging::secret_key(&connection_id));
    Ok(())
}

/// Stores (or clears) a connection's password in the keychain. There is no getter, on purpose.
#[tauri::command]
pub fn messaging_set_secret(connection_id: String, secret: String) -> Result<(), String> {
    let key = messaging::secret_key(&connection_id);
    if secret.is_empty() {
        let _ = crate::secrets::delete_secret(&key);
        Ok(())
    } else {
        crate::secrets::set_secret(&key, &secret)
    }
}

/// Whether a password is stored, so the form shows «saved» instead of an empty box.
#[tauri::command]
pub fn messaging_has_secret(connection_id: String) -> Result<bool, String> {
    Ok(crate::secrets::get_secret(&messaging::secret_key(&connection_id))?.is_some_and(|secret| !secret.is_empty()))
}

/// What the broker says about itself: also the way to try a connection.
#[tauri::command]
pub async fn messaging_get_overview(db: State<'_, Db>, connection_id: String) -> Result<Overview, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::overview(&connection, &secret).await
}

/// The topics, queues or streams of a broker, with what each holds.
#[tauri::command]
pub async fn messaging_list_channels(db: State<'_, Db>, connection_id: String) -> Result<Vec<Channel>, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::channels(&connection, &secret).await
}

/// Messages of a channel, without taking them. `from` is `latest` (the default), `earliest`, or
/// an offset or sequence number; `partition` narrows a Kafka topic to one.
#[tauri::command]
pub async fn messaging_list_messages(db: State<'_, Db>, connection_id: String, channel: String, partition: Option<i32>, from: Option<String>, limit: Option<usize>) -> Result<Vec<Message>, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::messages(&connection, &secret, &channel, partition, From::parse(from.as_deref().unwrap_or("")), limit.unwrap_or(50)).await
}

/// Who consumes a channel and how far behind each is.
#[tauri::command]
pub async fn messaging_list_groups(db: State<'_, Db>, connection_id: String, channel: String) -> Result<Vec<Group>, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::groups(&connection, &secret, &channel).await
}

/// Every consumer group of a Kafka cluster — or of the Kafka endpoint of Event Hubs — with its
/// state, its members and what each was assigned, and per topic and partition the committed offset,
/// the latest offset and the lag. `unread` marks a group with lag and no member reading. What could
/// not be read is null, never zero, and `notes` says what was left out. Reading only: no offset is
/// moved and no group is changed. On Event Hubs, only consumers of the Kafka protocol have groups
/// here; consumers of the Event Hubs SDKs keep their checkpoints elsewhere and are not listed.
#[tauri::command]
pub async fn messaging_list_consumer_groups(db: State<'_, Db>, connection_id: String) -> Result<ConsumerGroups, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::consumer_groups(&connection, &secret).await
}

/// One consumer group by name, asked of its coordinator: the same shape as the listing, with the
/// one group. Cheaper than the listing, so it is what is read again to see whether a lag grows.
#[tauri::command]
pub async fn messaging_get_consumer_group(db: State<'_, Db>, connection_id: String, group: String) -> Result<ConsumerGroups, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::consumer_group(&connection, &secret, &group).await
}

/// Publishes one message. Resending a message — out of a dead-letter queue, say — is this with
/// that message's body, key and headers, and it leaves the original where it was.
#[tauri::command]
pub async fn messaging_publish(db: State<'_, Db>, connection_id: String, message: Outgoing) -> Result<Published, String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::publish(&connection, &secret, &message).await
}

/// Empties a queue or a stream.
#[tauri::command]
pub async fn messaging_purge_channel(db: State<'_, Db>, connection_id: String, channel: String) -> Result<(), String> {
    let (connection, secret) = opened(&db, &connection_id)?;
    messaging::purge(&connection, &secret, &channel).await
}
