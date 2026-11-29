"""Makes one 3D model (GLB) from one picture, or from several views of one object.

Run by `src/local3d.mjs` inside the Python environment it installs:
    python worker.py <job.json>

The job names the kind (`hunyuan` or `triposr`), the pictures by view (`front`, and for a multiview model `left`, `back`,
`right`), the output file, the model and checked settings. Each line printed to stdout is a JSON progress event. Weights
are read from disk and nothing is downloaded.
"""
import json
import os
import sys

# Classes a Hunyuan config may name; keep in step with `hunyuanTargets` in `src/local3d-models.mjs`.
ALLOWED_TARGETS = {
    "hy3dgen.shapegen." + name
    for name in (
        "models.Hunyuan3DDiT", "models.denoisers.Hunyuan3DDiT", "models.denoisers.hunyuan3ddit.Hunyuan3DDiT", "models.denoisers.hunyuandit.HunYuanDiTPlain",
        "models.ShapeVAE", "models.autoencoders.ShapeVAE",
        "models.SingleImageEncoder", "models.DualImageEncoder", "models.conditioner.SingleImageEncoder", "models.conditioner.DualImageEncoder",
        "schedulers.FlowMatchEulerDiscreteScheduler", "schedulers.ConsistencyFlowMatchEulerDiscreteScheduler",
        "preprocessors.ImageProcessorV2", "preprocessors.MVImageProcessorV2",
        "pipelines.Hunyuan3DDiTPipeline", "pipelines.Hunyuan3DDiTFlowMatchingPipeline",
    )
}

# hy3dgen swaps in these FlashVDM decoders by repository name; only when they are on disk.
TURBO_VAES = {
    "Hunyuan3D-2": ("tencent/Hunyuan3D-2", "hunyuan3d-vae-v2-0-turbo"),
    "Hunyuan3D-2mv": ("tencent/Hunyuan3D-2", "hunyuan3d-vae-v2-0-turbo"),
    "Hunyuan3D-2mini": ("tencent/Hunyuan3D-2mini", "hunyuan3d-vae-v2-mini-turbo"),
}


def say(stage, **extra):
    print(json.dumps({"stage": stage, **extra}), flush=True)


def has_cutout(image):
    """True when the picture already has transparent pixels, so it needs no background removal."""
    return image.getchannel("A").getextrema()[0] < 255


def check_config(path):
    """Refuses a config that names a class outside ALLOWED_TARGETS (hy3dgen imports whatever `target` says) or another model to load."""
    import yaml

    with open(path, encoding="utf-8") as file:
        config = yaml.safe_load(file)

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "target":
                    name = value if isinstance(value, str) else ""
                    if name.startswith("hy3dshape."):
                        name = "hy3dgen.shapegen." + name[len("hy3dshape."):]
                    if name not in ALLOWED_TARGETS:
                        raise RuntimeError("config")
                if key == "version" and value is not None:
                    raise RuntimeError("config")
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    if not isinstance(config, dict):
        raise RuntimeError("config")
    walk(config)


def hunyuan(job):
    import torch
    from PIL import Image
    from hy3dgen.rembg import BackgroundRemover
    from hy3dgen.shapegen import (
        DegenerateFaceRemover,
        FaceReducer,
        FloaterRemover,
        Hunyuan3DDiTFlowMatchingPipeline,
    )

    models = os.environ["HY3DGEN_MODELS"]
    repo, subfolder, settings = job["repo"], job["subfolder"], job["settings"]
    check_config(os.path.join(models, repo, subfolder, "config.yaml"))

    remover = None
    views = {}
    for view, path in job["images"].items():
        image = Image.open(path).convert("RGBA")
        if settings["background"] and not has_cutout(image):
            say("background")
            remover = remover or BackgroundRemover()
            image = remover(image.convert("RGB"))
        views[view] = image

    say("model")
    pipeline = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
        repo, subfolder=subfolder, use_safetensors=job["safetensors"], variant=job["variant"], device="cuda",
    )
    if job["flashvdm"]:
        latent_shape = pipeline.vae.latent_shape
        turbo = TURBO_VAES.get(repo.split("/")[-1])
        pipeline.enable_flashvdm(mc_algo="mc", replace_vae=bool(turbo) and os.path.isdir(os.path.join(models, *turbo)))
        # FlashVDM may swap in a decoder configured for fewer tokens. Sample the DiT's own latent grid.
        pipeline.vae.latent_shape = latent_shape

    say("shape")
    with torch.inference_mode():
        mesh = pipeline(
            image=views if job["multiview"] else views["front"],
            num_inference_steps=settings["steps"],
            guidance_scale=settings["guidance"],
            octree_resolution=settings["detail"],
            num_chunks=20000,
            generator=torch.Generator("cuda").manual_seed(settings["seed"]),
            output_type="trimesh",
        )[0]

    say("mesh")
    if mesh is None or mesh.is_empty:
        raise RuntimeError("no-surface")
    mesh = FloaterRemover()(mesh)
    mesh = DegenerateFaceRemover()(mesh)
    mesh = FaceReducer()(mesh, max_facenum=settings["faces"])
    mesh.export(job["out"], file_type="glb")


def triposr(job):
    import numpy as np
    import rembg
    import torch
    import trimesh
    from PIL import Image

    # TripoSR asks Hugging Face for DINO's config file; hand it the pinned copy instead.
    import tsr.models.tokenizers.image as tokenizer

    dino_config = job["dinoConfig"]
    download = tokenizer.hf_hub_download
    tokenizer.hf_hub_download = lambda repo_id, filename, **kwargs: dino_config if repo_id == "facebook/dino-vitb16" else download(repo_id=repo_id, filename=filename, **kwargs)
    from tsr.system import TSR
    from tsr.utils import remove_background, resize_foreground

    settings = job["settings"]
    image = Image.open(job["images"]["front"])
    if settings["background"] or (image.mode == "RGBA" and has_cutout(image)):
        say("background")
        image = remove_background(image, rembg.new_session()) if settings["background"] else image
        image = resize_foreground(image, 0.85)
        image = np.array(image).astype(np.float32) / 255.0
        image = image[:, :, :3] * image[:, :, 3:4] + (1 - image[:, :, 3:4]) * 0.5
        image = Image.fromarray((image * 255.0).astype(np.uint8))
    else:
        image = image.convert("RGB")

    say("model")
    model = TSR.from_pretrained(job["modelDir"], config_name="config.yaml", weight_name="model.ckpt")
    model.renderer.set_chunk_size(4096)
    model.to("cuda")

    say("shape")
    with torch.no_grad():
        codes = model([image], device="cuda")

    say("mesh")
    mesh = model.extract_mesh(codes, True, resolution=settings["detail"])[0]
    # The stand-in marching cubes may wind faces the other way round; turn an inside-out mesh the right way out.
    trimesh.repair.fix_inversion(mesh)
    mesh.export(job["out"], file_type="glb")


def main(job_path):
    with open(job_path, encoding="utf-8") as file:
        job = json.load(file)
    say("loading")
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("no-cuda")
    {"hunyuan": hunyuan, "triposr": triposr}[job["kind"]](job)
    say("done")


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Exception as error:  # reported to the app as a short, readable reason
        text = str(error)
        reason = text if text in ("no-cuda", "no-surface", "config") else "failed"
        if "out of memory" in text.lower():
            reason = "memory"
        print(json.dumps({"stage": "error", "reason": reason, "detail": text[-300:]}), flush=True)
        sys.exit(1)
