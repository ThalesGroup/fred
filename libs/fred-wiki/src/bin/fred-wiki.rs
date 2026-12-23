// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Offline authoring; the library owns the same validation used by Control Plane.
use fred_wiki::bundle::{Bundle, MAX_BYTES, MAX_PAGES, validate_path};
use std::{
    collections::BTreeMap,
    error::Error,
    fs,
    io::{Read, Write},
    path::Path,
};

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let command = args.first().and_then(|arg| arg.to_str());
    match (command, args.len()) {
        (Some("init"), 2) => {
            let root = Path::new(&args[1]);
            fs::create_dir(root)?; // Never replace an existing source tree.
            fs::create_dir(root.join("getting-started"))?;
            for (name, content) in [
                (
                    "welcome.md",
                    "---\ntype: hub\ndescription: Our shared handbook.\n---\n# Our handbook\n\n[Getting started](getting-started/overview.md)\n",
                ),
                (
                    "getting-started/overview.md",
                    "---\ntype: hub\ndescription: Start here.\n---\n# Getting started\n\n[First steps](first-steps.md)\n",
                ),
                (
                    "getting-started/first-steps.md",
                    "---\ntype: procedure\ndescription: Your first steps.\n---\n# First steps\n\n1. Replace this example with your own instructions.\n",
                ),
            ] {
                fs::write(root.join(name), content)?;
            }
            println!(
                "Created {}. Edit its Markdown pages, then validate and pack it.",
                root.display()
            );
        }
        (Some("validate" | "pack"), count)
            if count == if command == Some("pack") { 3 } else { 2 } =>
        {
            let mut files = BTreeMap::new();
            let mut bytes = 0;
            read_tree(Path::new(&args[1]), "", &mut files, &mut bytes, 0)?;
            let bundle = Bundle::from_files(files)?;
            for entry in bundle.entries() {
                println!("{}: {}", entry.path, entry.title);
            }
            if command == Some("pack") {
                let bytes = bundle.archive()?;
                let mut output = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&args[2])?;
                output.write_all(&bytes)?;
                output.sync_all()?;
                println!(
                    "Created {} ({} pages).",
                    Path::new(&args[2]).display(),
                    bundle.entries().len()
                );
            } else {
                println!("Valid ({} pages).", bundle.entries().len());
            }
        }
        (Some("--help" | "-h"), 1) | (None, 0) => println!(
            "fred-wiki init DIRECTORY\nfred-wiki validate DIRECTORY\nfred-wiki pack DIRECTORY OUTPUT.zip\n\nOffline native Wiki bundles: one hub per directory, .md pages with a native\ntype and an initial # Title. Maximum 100 pages, four levels, 4 MiB.\nLocal Markdown links must name bundled pages. No attachments or raw HTML.\nOutputs must not already exist. Keep the ZIP outside the source directory."
        ),
        _ => {
            return Err(
                "Usage: fred-wiki init DIRECTORY | validate DIRECTORY | pack DIRECTORY OUTPUT.zip"
                    .into(),
            );
        }
    }
    Ok(())
}

fn read_tree(
    root: &Path,
    prefix: &str,
    files: &mut BTreeMap<String, String>,
    bytes: &mut usize,
    depth: usize,
) -> Result<(), Box<dyn Error>> {
    if depth > 3 || !fs::symlink_metadata(root)?.file_type().is_dir() {
        return Err(format!(
            "{}: expected a real directory within four levels",
            root.display()
        )
        .into());
    }
    // Keep enumeration bounded too: an empty or unrelated tree is not a bundle.
    for (count, item) in fs::read_dir(root)?.enumerate() {
        if count >= 2 * MAX_PAGES {
            return Err("too many directory entries".into());
        }
        let item = item?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| "non-UTF-8 filename")?;
        let path = format!("{prefix}{name}");
        let kind = item.file_type()?;
        if kind.is_dir() {
            validate_path(&format!("{path}/page.md"))?;
            let before = files.len();
            read_tree(&item.path(), &format!("{path}/"), files, bytes, depth + 1)?;
            if files.len() == before {
                return Err(format!("{path}: empty directories need a hub page").into());
            }
        } else if kind.is_file() {
            validate_path(&path)?;
            if files.len() == MAX_PAGES {
                return Err("bundle exceeds 100 pages".into());
            }
            let mut content = String::new();
            fs::File::open(item.path())?
                .take((MAX_BYTES - *bytes + 1) as u64)
                .read_to_string(&mut content)?;
            *bytes += content.len();
            if *bytes > MAX_BYTES {
                return Err("bundle exceeds 4 MiB".into());
            }
            files.insert(path, content);
        } else {
            return Err(format!("{path}: symlinks and special files are unsupported").into());
        }
    }
    Ok(())
}
