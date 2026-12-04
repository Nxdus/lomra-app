/** Tools the app offers to local agents and the external background CLI. */
export const toolDefs = [
  {
    name: 'generate_image',
    description: 'Generate an image with the selected (or specified) image model and add it to the canvas as a new image; the original stays. Uses selected canvas images (or item_ids) as references/image-to-image inputs and supports @Character mentions in the prompt.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the finished image should show. For an edit, describe the whole result, not only the change.' },
        aspect_ratio: { type: 'string', description: 'Optional, for example 1:1, 16:9 or 9:16.' },
        model: { type: 'string', description: 'Optional image model id override (for example sd/sd-turbo or openrouter/...).' },
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Optional canvas item IDs to use instead of the current canvas selection.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'generate_3d',
    description: 'Generate a 3D model with the selected (or specified) Lomra 3D model. Image-to-3D needs one image. For Multi-view, call canvas_selection with include_images, then map views to image indices.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the model should look like.' },
        viewIndices: {
          type: 'object',
          additionalProperties: false,
          description: 'Multi-view only. Map each view to the zero-based image index from canvas_selection/item_ids. Use each image at most once.',
          properties: Object.fromEntries(['front', 'back', 'left', 'right'].map((view) => [view, { type: 'integer', minimum: 0, maximum: 9 }])),
        },
        model: { type: 'string', description: 'Optional 3D model id override (for example local3d/hunyuan3d-2-mini).' },
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Optional canvas item IDs to use instead of the current canvas selection.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'generate_video',
    description: 'Generate a video with the selected (or specified) video model and add it to the canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the video should show.' },
        model: { type: 'string', description: 'Optional video model id override.' },
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Optional canvas item IDs (first image is used as start frame if supported).' },
        aspect_ratio: { type: 'string', description: 'Optional aspect ratio (for example 16:9 or 9:16).' },
        duration: { type: 'number', description: 'Optional clip duration in seconds.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'canvas_selection',
    description: 'List the selected canvas items, their workspace file paths, and chosen generation models. Set include_images to true to view the selected images.',
    inputSchema: {
      type: 'object',
      properties: {
        include_images: { type: 'boolean', description: 'Return previews of the selected images.' },
      },
    },
  },
  {
    name: 'list_canvases',
    description: 'List all saved canvases in the workspace and show which canvas is currently open.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_canvas',
    description: 'Create and switch to a new blank canvas, optionally giving it a name.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Optional display name for the new canvas.' },
      },
    },
  },
  {
    name: 'switch_canvas',
    description: 'Switch the open Lomra window to an existing canvas by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        canvas_id: { type: 'string', description: 'Target canvas ID (for example default or canvas-...).' },
      },
      required: ['canvas_id'],
    },
  },
  {
    name: 'rename_canvas',
    description: 'Rename the active canvas or a specified canvas ID.',
    inputSchema: {
      type: 'object',
      properties: {
        canvas_id: { type: 'string', description: 'Canvas ID to rename; defaults to the currently open canvas.' },
        name: { type: 'string', description: 'New non-empty canvas name.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'canvas_items',
    description: 'List all items on the active canvas (or a saved canvas by ID), including position, size, selection, provenance, and workspace file paths.',
    inputSchema: {
      type: 'object',
      properties: {
        canvas_id: { type: 'string', description: 'Optional saved canvas ID; defaults to the currently open canvas.' },
      },
    },
  },
  {
    name: 'select_items',
    description: 'Set the selected items on the active canvas by item ID (pass an empty array to clear selection).',
    inputSchema: {
      type: 'object',
      properties: {
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Canvas item IDs to select.' },
      },
      required: ['item_ids'],
    },
  },
  {
    name: 'remove_items',
    description: 'Remove items from the active canvas by item ID.',
    inputSchema: {
      type: 'object',
      properties: {
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Canvas item IDs to remove.' },
      },
      required: ['item_ids'],
    },
  },
  {
    name: 'import_file',
    description: 'Import a local image (PNG, JPEG, WebP, GIF), video (MP4, WebM), or 3D model (GLB) from disk onto the active canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute or relative path to the local media file.' },
        x: { type: 'number', description: 'Optional canvas X coordinate.' },
        y: { type: 'number', description: 'Optional canvas Y coordinate.' },
        select: { type: 'boolean', description: 'Select the imported item on the canvas (default true).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_characters',
    description: 'List all saved Characters with their notes, cover index, and workspace image file paths.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'save_character',
    description: 'Save a new reusable Character (@name) from local reference image files and/or existing canvas image items.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Character alias without spaces (letters, numbers, hyphens, underscores).' },
        notes: { type: 'string', description: 'Optional appearance notes.' },
        path: { type: 'string', description: 'Single local image file path.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Up to 10 local image file paths.' },
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Optional canvas image item IDs to save as references.' },
        cover_index: { type: 'integer', minimum: 0, maximum: 9, description: 'Zero-based cover image index (default 0).' },
      },
      required: ['name'],
    },
  },
  {
    name: 'delete_character',
    description: 'Delete a saved Character by ID or @name.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Character ID (character-...).' },
        name: { type: 'string', description: 'Character name (with or without leading @).' },
      },
    },
  },
  {
    name: 'list_models',
    description: 'List the currently selected models, aspect ratio, local SD/3D/Picture AI model statuses, available cloud and browser picture/video/3D models with capabilities, and whether API providers are configured (never returns API keys).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'select_models',
    description: 'Update the active models (picture, video, three_d, llm) and/or default picture aspect ratio.',
    inputSchema: {
      type: 'object',
      properties: {
        picture: { type: 'string', description: 'Image model ID (e.g. sd/sd-turbo, openrouter/..., fal-ai/..., chatgpt-browser/create-image).' },
        video: { type: 'string', description: 'Video model ID.' },
        three_d: { type: 'string', description: '3D model ID (e.g. local3d/hunyuan3d-2-mini, fal-ai/...).' },
        llm: { type: 'string', description: 'LLM model ID (e.g. ollama/..., openrouter/...).' },
        aspect_ratio: { type: 'string', description: 'Default image aspect ratio (for example 1:1, 16:9, 9:16, or empty string to clear).' },
      },
    },
  },
  {
    name: 'remove_background',
    description: 'Remove the background from the specified or currently selected canvas image (runs locally via Picture AI if installed, otherwise Fal BiRefNet if configured).',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Optional canvas image item ID; defaults to the single selected image.' },
      },
    },
  },
  {
    name: 'upscale_image',
    description: 'Upscale the specified or currently selected canvas image by 2x or 4x (runs locally via Picture AI if installed, otherwise Fal ESRGAN if configured).',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Optional canvas image item ID; defaults to the single selected image.' },
        scale: { type: 'integer', enum: [2, 4], description: 'Upscale factor: 2 or 4 (default 2).' },
      },
    },
  },
  {
    name: 'crop_image',
    description: 'Crop, split, resize, rotate, or flip a canvas image locally without AI regeneration, adding each output to the canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Optional canvas image item ID; defaults to the single selected image.' },
        regions: {
          type: 'array',
          minItems: 1,
          maxItems: 16,
          items: {
            type: 'object',
            properties: {
              x: { type: 'number', minimum: 0, maximum: 1 },
              y: { type: 'number', minimum: 0, maximum: 1 },
              width: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
              height: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
              label: { type: 'string', maxLength: 80 },
            },
            required: ['x', 'y', 'width', 'height'],
          },
        },
        padding: { type: 'number', minimum: 0, maximum: 0.5 },
        width: { type: 'integer', minimum: 1, maximum: 8192 },
        height: { type: 'integer', minimum: 1, maximum: 8192 },
        rotate: { type: 'integer', enum: [0, 90, 180, 270] },
        flip: { type: 'boolean' },
      },
      required: ['regions'],
    },
  },
  {
    name: 'inspect_3d',
    description: 'Inspect a GLB 3D model on the canvas locally (bytes, triangles, vertices, materials, textures, animations).',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Optional canvas GLB item ID; defaults to the single selected GLB.' },
      },
    },
  },
  {
    name: 'optimize_3d',
    description: 'Optimize a GLB 3D model on the canvas locally and add the reduced GLB as a new canvas item.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Optional canvas GLB item ID; defaults to the single selected GLB.' },
        max_texture_size: { type: 'integer', enum: [512, 1024, 2048, 4096] },
        target_triangles: { type: 'integer', minimum: 0, maximum: 5000000 },
        language: { type: 'string', enum: ['en', 'th'] },
      },
    },
  },
  {
    name: 'render_3d_views',
    description: 'Render orthographic PNG views (front, right, back, left) of a canvas GLB locally and add them to the canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Optional canvas GLB item ID; defaults to the single selected GLB.' },
        views: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: { type: 'string', enum: ['front', 'right', 'back', 'left'] },
        },
      },
    },
  },
  {
    name: 'storyboard_status',
    description: 'Get the active canvas storyboard (story text, characters, shots, generated image/clip IDs, and workspace file paths).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'storyboard_draft',
    description: 'Draft or revise the storyboard story on the active canvas using the selected LLM (supports @Character mentions and reference images).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Story prompt or revision instruction.' },
        item_ids: { type: 'array', items: { type: 'string' }, description: 'Optional canvas image item IDs to attach for a new storyboard.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'storyboard_draft_shots',
    description: 'Draft the ordered shot list from the active storyboard story using the selected LLM.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'storyboard_generate_shot',
    description: 'Generate the still image for one storyboard shot by zero-based shot_index.',
    inputSchema: {
      type: 'object',
      properties: {
        shot_index: { type: 'integer', minimum: 0, description: 'Zero-based shot index.' },
      },
      required: ['shot_index'],
    },
  },
  {
    name: 'storyboard_make_video',
    description: 'Generate any missing shot images/clips for the active storyboard and stitch them into one MP4 on the canvas (requires ffmpeg to be installed).',
    inputSchema: { type: 'object', properties: {} },
  },
];
