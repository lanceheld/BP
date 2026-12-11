/// Builds and runs the Tauri application. No commands or plugins are registered:
/// the frontend (`@bp/ui`) has no native capabilities yet.
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Blank Page");
}

#[cfg(test)]
mod tests {
    #[test]
    fn config_product_name_and_window_title() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().product_name.as_deref(), Some("Blank Page"));
        let windows = &context.config().app.windows;
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].title, "Blank Page");
    }
}
