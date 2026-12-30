#[tokio::main]
async fn main() {
    hypershot_engine::server::run().await;
}
