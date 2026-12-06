//! Trains Kestrel's network with bullet on a CUDA GPU.
//!
//! `kestrel-trainer [--id NAME] [--superbatches N] [--hidden N] [--out DIR] TRAIN.bin [VALID.bin]`
//!
//! The layout, quantisation and saved format are version 1 of the network contract in
//! `docs/ML_PIPELINE.md` (section 2): `(768 -> hidden)x2 -> 1`, SCReLU, `QA = 255`,
//! `QB = 64`, scale 400. Each checkpoint's `quantised.bin` is turned into a `.nnue` file by
//! the exporter in `training/`. One superbatch is 6104 batches of 16,384 positions (about
//! 100 million positions).

use bullet_lib::{
    game::inputs::Chess768,
    nn::optimiser::AdamW,
    trainer::{
        save::SavedFormat,
        schedule::{lr, wdl, TrainingSchedule, TrainingSteps},
        settings::{LocalSettings, TestDataset},
    },
    value::{loader::DirectSequentialDataLoader, ValueTrainerBuilder},
};

const QA: i16 = 255;
const QB: i16 = 64;
const SCALE: f32 = 400.0;

fn main() {
    let mut id = String::from("kestrel");
    let mut superbatches = 40usize;
    let mut hidden = 128usize;
    let mut out = String::from("data/nets");
    // Weight on the game result; the Lichess evaluation database has none (`docs/ML_PIPELINE.md`).
    let mut wdl = 0.0f32;
    let mut paths = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().expect("missing value after an option");
        match arg.as_str() {
            "--id" => id = value(),
            "--superbatches" => superbatches = value().parse().expect("--superbatches"),
            "--hidden" => hidden = value().parse().expect("--hidden"),
            "--out" => out = value(),
            "--wdl" => wdl = value().parse().expect("--wdl"),
            _ => paths.push(arg),
        }
    }
    assert!(
        !paths.is_empty() && paths.len() <= 2,
        "usage: kestrel-trainer [options] TRAIN.bin [VALID.bin]"
    );

    let mut trainer = ValueTrainerBuilder::default()
        .dual_perspective()
        .optimiser(AdamW)
        .inputs(Chess768)
        .save_format(&[
            SavedFormat::id("l0w").round().quantise::<i16>(QA),
            SavedFormat::id("l0b").round().quantise::<i16>(QA),
            SavedFormat::id("l1w").round().quantise::<i16>(QB),
            SavedFormat::id("l1b").round().quantise::<i16>(QA * QB),
        ])
        .loss_fn(|output, target| output.sigmoid().squared_error(target))
        .build(|builder, stm_inputs, ntm_inputs| {
            let l0 = builder.new_affine("l0", 768, hidden);
            let l1 = builder.new_affine("l1", 2 * hidden, 1);
            let stm_hidden = l0.forward(stm_inputs).screlu();
            let ntm_hidden = l0.forward(ntm_inputs).screlu();
            l1.forward(stm_hidden.concat(ntm_hidden))
        });

    let initial_lr = 0.001;
    let schedule = TrainingSchedule {
        net_id: id,
        eval_scale: SCALE,
        steps: TrainingSteps {
            batch_size: 16_384,
            batches_per_superbatch: 6104,
            start_superbatch: 1,
            end_superbatch: superbatches,
        },
        wdl_scheduler: wdl::ConstantWDL { value: wdl },
        lr_scheduler: lr::CosineDecayLR {
            initial_lr,
            final_lr: initial_lr * 0.3f32.powi(5),
            final_superbatch: superbatches,
        },
        save_rate: 10,
    };

    let settings = LocalSettings {
        threads: 4,
        test_set: paths.get(1).map(|p| TestDataset::at(p)),
        output_directory: &out,
        batch_queue_size: 32,
    };

    let loader = DirectSequentialDataLoader::new(&[paths[0].as_str()]);
    trainer.run(&schedule, &settings, &loader);
}
